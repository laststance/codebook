import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { NODE_TEST_PROFILE } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import type {
  NodeTestHistoryIndex,
  NodeTestLearningMaterialContent,
} from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { readResource } from '../resources'
import type { NodeTestRuntime } from '../runtime'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { projectNodeTestSection } from '../utils/projectNodeTestSection'
import { sanitizeNodeTestHistory } from '../utils/sanitizeNodeTestHistory'

import { createHarness } from './helpers'

/** Bun's report of a run whose title pattern ran the cited test and a second test whose titles join alike. */
const BUN_TWO_TESTS =
  'The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test.'

/** Bun's report of a run whose title pattern ran no test of the cited file. */
const BUN_NO_MATCH = 'The title pattern matched no test in src/theme.test.ts.'

/** Vitest's report of a run whose name pattern ran two tests. */
const VITEST_TWO_TESTS =
  'Vitest ran 2 tests (["theme","switches to dark"], ["theme switches","to dark"]); Codebook requires exactly the cited test.'

/** The harness's cited source, `src/theme.ts`, whose hash the configuration's stop names. */
const THEME_SOURCE_TEXT = 'const nextTheme = "dark";\n'

/** What a Bun run's final continuation answers when Bun's report shows the cited test failed while Bun exited 0: the actual exit beside the report's verdict. */
const BUN_FAILED_DESPITE_EXIT_ZERO = {
  exitCode: 0,
  signal: null,
  output: ' 0 pass\n 1 fail\n',
  elapsedMs: 40,
  reportStatus: 'failed' as const,
}

/** What the fake owned run does: its runner, its stops, the report's refusal it keeps, and how its continuations end. */
type RefusalRunSteps = {
  adapter: NodeTestConfiguration['adapter']
  stops?: 1 | 2
  /** The sentence the run's report refused the cited test with, kept once the run read its report. */
  refusal?: string
  /** What the final continuation answers or throws. */
  complete?: () => ReturnType<NodeTestRuntime['complete']>
  /** The detail the final continuation journals as `node-test.result` before it answers, as {@link OwnedNodeTestRun.complete} does; absent → it journals no result event. */
  resultEvent?: Record<string, unknown>
  /** Makes the advance to the next stop fail, as a test that exited before it does. */
  advanceFails?: () => Error
  /** Makes the preparation fail before the first stop, as a test that exited before it does; nothing reaches a stop. */
  prepareFails?: () => Error
  /** The sentence the run keeps from its first stop on, before any report, as the owned run does at a pause read after Bun entered a second test. */
  refusalAtFirstStop?: string
  /** The events the run journals while its first stop is awaited, before it answers that stop, as {@link OwnedNodeTestRun} journals a Bun pause outside the cited test or a test window it could not read. */
  eventsBeforeFirstStop?: ReadonlyArray<{
    type: string
    detail: Record<string, unknown>
  }>
  /** The run withdraws its stops' attribution at the pause of declared stop `stop` (zero-based), as the owned run does at a pause read after Bun entered a second test or with an unread test window: from that stop on, each stop it captures carries `reason` for the history's journal, and the run keeps `reason` as its refusal; a report read at the end clears it unless `keptAfterReport` (an unread window, which no report clears). */
  withdrawsAtStop?: { stop: number; reason: string; keptAfterReport?: boolean }
  /** The run withdraws its stops' attribution while it advances to the next stop, with this sentence, at a pause it resumes outside the cited test, as the owned run does at an afterAll hook's pause after Bun entered a second test: it journals `node-test.stops-unattributed` with the sentence at 15 ms, keeps the sentence as its refusal and captures no stop; the advance then waits until the test lets it end (`releaseAdvance`), and fails as one whose test ended before the stop. */
  withdrawsWhileAdvancing?: string
  /** The final continuation journals the report's refusal (`refusal`) as `node-test.stops-unattributed` at the result's time, 40 ms, before it answers, as {@link OwnedNodeTestRun} journals it once Bun's report refused the cited test. */
  journalsRefusalAtCompletion?: boolean
  /** The events the final continuation journals before its result, as {@link OwnedNodeTestRun} journals `node-test.final-continue-refused` when the debugger refused that continuation after the test process had ended. */
  eventsAtCompletion?: ReadonlyArray<{
    type: string
    detail: Record<string, unknown>
  }>
}

/**
 * Starts the harness's node-test service with a fake owned run of the given runner, recording into a real history store; the run keeps the report's refusal once its report was read, at the final continuation or at an advance that fails, as {@link OwnedNodeTestRun} does.
 * @param steps - What the fake run does.
 * @returns The harness, its service and a start function.
 */
async function refusalRunHarness(steps: RefusalRunSteps) {
  const harness = await createHarness()
  const { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  service.environment.build.sourceHash = 'f'.repeat(64)
  const base = harness.configuration
  const inspections: NodeTestConfiguration['inspections'] = [
    { path: 'nextTheme', mode: 'value', required: true },
  ]
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: steps.adapter,
    book: base.book,
    testFile: 'src/theme.test.ts',
    testTitles: ['theme', 'switches to dark'],
    testHash: 'a'.repeat(64),
    source: base.source,
    inspections,
    ...(steps.stops === 2
      ? {
          additionalStops: [{ ...base.source, anchorIndex: 0, inspections }],
        }
      : {}),
  }
  const withdrawal = steps.withdrawsAtStop
  const stops = Array.from({ length: steps.stops ?? 1 }, (_, index) => ({
    // A stop captured once the run withdrew its stops' attribution carries the run's sentence, as the owned run's does.
    ...(withdrawal && index >= withdrawal.stop
      ? { unattributed: withdrawal.reason }
      : {}),
    index,
    runId: 'node-run',
    sessionId: 'owned-session',
    threadId: 7,
    elapsedMs: 10 + index * 10,
    worker: {},
    source: base.source,
    frame: { id: 10 + index, name: 'selectTheme', line: 1, column: 1 },
    variables: [{ name: 'nextTheme', value: "'dark'" }],
    facts: [
      { path: 'nextTheme', mode: 'value', display: "'dark'", type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      // The captured source verifies, so the stop's debugger state is no capture gap of its own.
      frames: [
        {
          name: 'selectTheme',
          line: 1,
          column: 1,
          source: {
            name: base.source.path,
            text: THEME_SOURCE_TEXT,
            hash: base.source.hash,
            line: 1,
          },
          scopes: [{ name: 'Local', variables: [0] }],
        },
      ],
      variables: [{ name: 'nextTheme', value: "'dark'", children: [] }],
      limitations: [],
    },
  })) as unknown as NodeTestSourceStop[]
  let cursor = 0
  let refusal: string | undefined
  // The service's journal of the run, handed to the run when the service creates it.
  let journal: ((type: string, detail?: unknown) => unknown) | undefined
  // A held advance ends once the test lets it; the journal of its withdrawal is awaited first.
  let releaseAdvance!: () => void
  const advanceMayEnd = new Promise<void>((resolve) => {
    releaseAdvance = resolve
  })
  let advanceJournaled!: () => void
  const advanceWithdrew = new Promise<void>((resolve) => {
    advanceJournaled = resolve
  })
  const runtime: NodeTestRuntime = {
    id: 'node-run',
    get reportRefusal() {
      return refusal
    },
    async prepare() {
      // A test that exited before its first stop has its report read, as the owned run's early-exit explanation does.
      if (steps.prepareFails) {
        refusal = steps.refusal
        throw steps.prepareFails()
      }
      refusal =
        withdrawal?.stop === 0 ? withdrawal.reason : steps.refusalAtFirstStop
      for (const event of steps.eventsBeforeFirstStop ?? [])
        await journal?.(event.type, event.detail)
      return stops[cursor]!
    },
    hasNextStop() {
      return cursor < stops.length - 1
    },
    async advance() {
      // A test that exited before the next stop has its report read, as the owned run's early-exit explanation does.
      if (steps.advanceFails) {
        refusal = steps.refusal
        throw steps.advanceFails()
      }
      // A pause resumed outside the cited test withdraws the stops, journaled at once, and no stop follows it.
      if (steps.withdrawsWhileAdvancing !== undefined) {
        refusal = steps.withdrawsWhileAdvancing
        await journal?.('node-test.stops-unattributed', {
          reason: steps.withdrawsWhileAdvancing,
          elapsedMs: 15,
        })
        advanceJournaled()
        await advanceMayEnd
        throw new Error(
          'Owned Node test exited with code 0 before declared stop 2.',
        )
      }
      cursor++
      if (withdrawal?.stop === cursor) refusal = withdrawal.reason
      return stops[cursor]!
    },
    async complete() {
      // The report read at the end clears a withdrawal it can tell apart (a second test that was the cited test again), never an unread window's.
      refusal =
        steps.refusal ??
        (withdrawal?.keptAfterReport === true ? refusal : undefined)
      // The report's refusal is journaled when the read ends, at the result's time.
      if (steps.journalsRefusalAtCompletion)
        await journal?.('node-test.stops-unattributed', {
          reason: steps.refusal,
          elapsedMs: 40,
        })
      for (const event of steps.eventsAtCompletion ?? [])
        await journal?.(event.type, event.detail)
      if (steps.resultEvent)
        await journal?.('node-test.result', steps.resultEvent)
      return steps.complete
        ? steps.complete()
        : { exitCode: 0, signal: null, output: 'ok', elapsedMs: 40 }
    },
    async stop() {},
  }
  service.environment.createNodeTestRun = async (_configuration, record) => {
    journal = record
    await record('node-test.output', {
      sequence: 1,
      elapsedMs: 3,
      channel: 'stdout',
      text: 'bun test v1.4.5',
    })
    return runtime
  }
  return {
    harness,
    service,
    /** Settles once a run that withdraws its stops while it advances ({@link RefusalRunSteps.withdrawsWhileAdvancing}) journaled that withdrawal. */
    advanceWithdrew,
    /** Lets a held advance end ({@link RefusalRunSteps.withdrawsWhileAdvancing}). */
    releaseAdvance,
    /** Starts the run and waits for its preparation, paused at its first stop. */
    start: async () => {
      const receipt = service.start({
        instanceId: service.instanceId,
        profile: NODE_TEST_PROFILE,
        key: 'theme-run',
        configuration,
      })
      const record = service.record(receipt)
      await record.preparation
      return { record, studyId: `${service.instanceId}_${record.id}` }
    },
  }
}

/**
 * Continues the run's current pause with the arguments its run resource gives, and says how the continuation ended.
 * @param service - The run's service.
 * @param record - The run.
 * @returns `continued`, or the code of the error the continuation ended with.
 */
async function continueCurrentPause(
  service: Awaited<ReturnType<typeof refusalRunHarness>>['service'],
  record: ReturnType<
    Awaited<ReturnType<typeof refusalRunHarness>>['service']['record']
  >,
): Promise<string> {
  const args = service.state(record).participants.server?.continueArguments
  assert.ok(args, 'the run is paused at a stop it can continue')
  return service.continue(args).then(
    () => 'continued',
    (error: unknown) => (error instanceof StudyError ? error.code : 'unknown'),
  )
}

/**
 * Words the capture line a reopened test replay shows for its sealed history, at its first stop, as the Study pane does.
 * @param history - The history as the store read it.
 * @returns The Study section's capture line, or `undefined` for a complete capture.
 */
function captureLineOf(history: NodeTestHistoryIndex): string | undefined {
  const shown = sanitizeNodeTestHistory(history)
  return projectNodeTestSection({
    history: shown,
    selected: shown.entries.find((entry) => entry.type === 'stop'),
    selectedStopVerified: true,
    applicationClosed: false,
  }).captureReason
}

/**
 * Reads a history's learning-material resource as the agent does and parses its JSON; the material fits one page.
 * @param service - The run's service.
 * @param studyId - The history's study id.
 * @returns The resource's JSON.
 */
async function learningMaterialResourceOf(
  service: Parameters<typeof readResource>[0],
  studyId: string,
): Promise<{ revision: number; withdrawnCitations?: unknown }> {
  const resource = await readResource(
    service,
    `codebook://node-history/${studyId}/learning-material`,
  )
  if (!('text' in resource))
    throw new Error('The learning-material resource answered no text.')
  return JSON.parse(JSON.parse(resource.text).content)
}

/** Learning material whose one step cites the given event as the cited test's observation. */
function materialCiting(
  reference: NonNullable<
    NodeTestLearningMaterialContent['steps'][number]['reference']
  >,
): NodeTestLearningMaterialContent {
  return {
    question: 'How does the theme switch to dark?',
    title: 'Theme switch',
    summary: 'The selector reads the next theme.',
    participants: [
      { id: 'test', label: 'Test' },
      { id: 'theme', label: 'Theme' },
    ],
    steps: [
      {
        id: 'step-one',
        from: 'test',
        to: 'theme',
        label: 'Select the theme',
        explanation: 'The next theme read dark at this moment.',
        evidence: 'observed',
        reference,
      },
    ],
  }
}

// Value: protects=F3 and F12 for a Bun run that exits 1 after Bun's report shows two matched tests: the run's error names Bun's report (never Vitest's), the sealed history's reason and the reopened replay's capture line name the report's sentence whole, the seal attributes the run's stops to no test, nodeTest.captureMissing names the report's sentence and nodeTest.learningMissing asks no step for the stop, and codebook_explain_node_history refuses a step that cites it; fails_when=the error says "Vitest's test report" for a Bun run, the replay's capture line loses the report, the seal holds no mark, captureMissing is empty (the chat could then claim saved learning), the stop is asked for, or the stop step is saved as the cited test's observation; why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=the real run's report reading (ownedNodeTestRunBun tests) and the Study pane's drawing of the line
test('a Bun run whose report matched two tests names Bun’s report and seals its stops as attributed to no test, which no saved step can cite', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: BUN_TWO_TESTS,
    complete: async () => ({
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\n',
      elapsedMs: 40,
      reportFailure: BUN_TWO_TESTS,
    }),
  })
  try {
    const { record, studyId } = await run.start()
    const stopHash = record.nodeStops![0]!.source.hash

    // Act
    const continued = await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')
    const state = run.service.state(record)
    const history = await run.service.nodeHistoryStore!.read(studyId)
    const explained = await run.service
      .explainNodeHistory({
        studyId,
        expectedRevision: 0,
        content: materialCiting({
          type: 'stop',
          sequence: 2,
          sourceHash: stopHash,
        }),
      })
      .then(
        () => undefined,
        (error: unknown) =>
          error instanceof StudyError
            ? { code: error.code, message: error.message }
            : error,
      )

    // Assert
    assert.equal(continued, 'continued')
    assert.equal(
      history.reason,
      'Test failed · exit code 1, and Bun\'s test report could not confirm the cited test: The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test.',
    )
    assert.equal(
      captureLineOf(history),
      'Capture partial: Test failed · exit code 1, and Bun\'s test report could not confirm the cited test: The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test.',
    )
    assert.equal(
      state.error?.message,
      'Test failed · exit code 1, and Bun\'s test report could not confirm the cited test: The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test.',
    )
    assert.equal(state.nodeTest?.historyStatus, 'partial')
    assert.deepEqual(history.seal?.unattributedStops, {
      reason: BUN_TWO_TESTS,
    })
    assert.deepEqual(state.nodeTest?.captureMissing, [
      { kind: 'stop-attribution', reason: BUN_TWO_TESTS },
    ])
    assert.deepEqual(state.nodeTest?.learningMissing, [
      { kind: 'summary' },
      { kind: 'result' },
    ])
    assert.deepEqual(explained, {
      code: 'INVALID_REFERENCE',
      message: `codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference. (history codebook://node-history/${studyId})`,
    })
  } finally {
    await run.harness.close()
  }
})

// protects=F3 for a Bun run that exits 0 while its report refuses the cited test: the run ends with the report's error and no result entry, its reopened replay's capture line names the report's sentence, and its sealed history attributes the stops to no test beside the missing execution; fails_when=a refused run that Bun exited 0 keeps citable stops, loses the execution gap, or its capture line drops the report; no_claim=the error's own wording (completeOwned's tests) and the Study pane's drawing
test('a Bun run that exits 0 under a refusing report seals its stops as attributed to no test beside the missing execution', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: BUN_TWO_TESTS,
    complete: async () => {
      throw new Error(BUN_TWO_TESTS)
    },
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')
    const state = run.service.state(record)
    const history = await run.service.nodeHistoryStore!.read(studyId)

    // Assert
    assert.equal(continued, 'RUNTIME_FAILED')
    assert.equal(state.nodeTest?.historyStatus, 'partial')
    assert.equal(
      captureLineOf(history),
      'Capture partial: The study operation failed. Cause: The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test.',
    )
    assert.deepEqual(history.seal?.unattributedStops, {
      reason: BUN_TWO_TESTS,
    })
    assert.deepEqual(state.nodeTest?.captureMissing, [
      { kind: 'stop-attribution', reason: BUN_TWO_TESTS },
      { kind: 'execution' },
    ])
  } finally {
    await run.harness.close()
  }
})

// protects=F3 after an early exit: a Bun run that ended before its second stop under a refusing report seals the stop it reached as attributed to no test, so that stop asks no step either; fails_when=only a run that reached its result is marked, so the stop of a run that exited early under the same report stays citable as the cited test's; no_claim=the early-exit sentence (ownedNodeTestRunBun tests)
test('a Bun run that exits before its second stop under a refusing report seals its first stop as attributed to no test', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    stops: 2,
    refusal: BUN_TWO_TESTS,
    advanceFails: () =>
      new Error(
        `Owned Node test exited with code 0 before declared stop 2. ${BUN_TWO_TESTS} Its output is in the Codebook test output; see codebook://help/node-test.`,
      ),
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')
    const state = run.service.state(record)
    const history = await run.service.nodeHistoryStore!.read(studyId)

    // Assert
    assert.equal(continued, 'RUNTIME_FAILED')
    assert.equal(
      history.entries.filter((entry) => entry.type === 'stop').length,
      1,
    )
    assert.deepEqual(history.seal?.unattributedStops, {
      reason: BUN_TWO_TESTS,
    })
    assert.deepEqual(state.nodeTest?.learningMissing, [{ kind: 'summary' }])
  } finally {
    await run.harness.close()
  }
})

// Value: protects=F3's mark needs a stop: a Bun run whose title pattern matched no test exits before its first stop under that refusing report, and its history still seals partial and reopens verified, with no stop attributed to no test and only the missing execution named, in the run resource and in the store alike; fails_when=the seal attributes stops to no test although the run recorded none (the writer's rule for a history without a stop is dropped), so the store reads the run's replay as damaged and Saved studies list it unavailable; why_new=Cycle 0156 /gstack-ship Step 7 coverage audit: every refused run of this file reached a stop, and the history tests edit a stop-less seal by hand, leaving the writer's omission of the mark open; seam=none; no_claim=the early-exit sentence itself (ownedNodeTestRunBun tests) and a real Bun run (the owned run is a fake that keeps the report's refusal as OwnedNodeTestRun does)
test('a Bun run whose title pattern matched no test ends before its first stop and its replay still reopens, with no stop attributed to no test', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: BUN_NO_MATCH,
    prepareFails: () =>
      new StudyError(
        'RUNTIME_FAILED',
        `Owned Node test exited with code 1 before declared stop 1. ${BUN_NO_MATCH} Its output is in the Codebook test output; see codebook://help/node-test.`,
      ),
  })
  try {
    // Act
    const { record, studyId } = await run.start()
    await waitUntil(() => record.stopped, 'the refused run released')
    const state = run.service.state(record)
    const summary = await run.service.nodeHistoryStore!.summarize(studyId)

    // Assert
    assert.deepEqual(
      {
        historyStatus: state.nodeTest?.historyStatus,
        captureMissing: state.nodeTest?.captureMissing,
      },
      { historyStatus: 'partial', captureMissing: [{ kind: 'execution' }] },
    )
    assert.deepEqual(
      {
        verification: summary?.verification,
        stopCount: summary?.stopCount,
        captureMissing: summary?.captureMissing,
      },
      {
        verification: 'verified',
        stopCount: 0,
        captureMissing: [{ kind: 'execution' }],
      },
    )
  } finally {
    await run.harness.close()
  }
})

// protects=F12's Vitest wording and the header 2 compatibility: a Vitest run whose report refused the cited test names Vitest's report in its error and seals without the Bun-only mark, so Codebook 0.2.151 still reads its history; fails_when=the error names Bun for a Vitest run, or a Vitest seal gains the mark an older Codebook's strict seal refuses; no_claim=that this Vitest run's stops belong to the cited test (F3's Vitest gap: they stay citable)
test('a Vitest run whose report matched two tests names Vitest’s report and keeps its seal readable by an older Codebook', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'vitest-node',
    refusal: VITEST_TWO_TESTS,
    complete: async () => ({
      exitCode: 1,
      signal: null,
      output: 'Tests 1 failed | 1 passed',
      elapsedMs: 40,
      reportFailure: VITEST_TWO_TESTS,
    }),
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')
    const state = run.service.state(record)
    const history = await run.service.nodeHistoryStore!.read(studyId)

    // Assert
    assert.equal(
      state.error?.message,
      'Test failed · exit code 1, and Vitest\'s test report could not confirm the cited test: Vitest ran 2 tests (["theme","switches to dark"], ["theme switches","to dark"]); Codebook requires exactly the cited test.',
    )
    assert.equal(history.header.version, 2)
    assert.equal(history.seal?.unattributedStops, undefined)
    assert.deepEqual(state.nodeTest?.captureMissing, [])
  } finally {
    await run.harness.close()
  }
})

// Value: protects=p1/outside-voice#3 end to end in the service: a Bun run that keeps its attribution refusal from a pause on, before any report (the second matched test reached the stop), and is saved at that pause seals its stops as attributed to no test, so nodeTest.captureMissing names the refusal and no saved step can claim the stop; fails_when=a seal at a pause reads the run's refusal only after its result, so the save keeps the second test's stop citable as the cited test's; why_new=no test sealed a run at a pause while its run already refused the attribution (a guard of the seal path the run's new refusal relies on, green before it, not a red test); seam=none; no_claim=when the owned run keeps the refusal (ownedNodeTestRunBun tests), and a pause of the first matched test (O10 keeps it citable)
test('a Bun run saved at a pause after its run withdrew the stops’ attribution seals them as attributed to no test, before any report', async () => {
  // Arrange
  const runTimeRefusal =
    "Bun had entered 2 tests of src/theme.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusalAtFirstStop: runTimeRefusal,
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    const state = await run.service.stop({
      instanceId: run.service.instanceId,
      runId: record.id,
    })
    const history = await run.service.nodeHistoryStore!.read(studyId)

    // Assert
    assert.equal(state.nodeTest?.historyStatus, 'partial')
    assert.deepEqual(history.seal?.unattributedStops, {
      reason: runTimeRefusal,
    })
    assert.deepEqual(state.nodeTest?.captureMissing, [
      { kind: 'stop-attribution', reason: runTimeRefusal },
      { kind: 'execution' },
    ])
  } finally {
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 2 second-test-withdrawal-in-memory end to end: a codebook_explain_node_history save the chat sends at a Bun run's pause after the run withdrew its stops' attribution (the second test Bun entered reached the stop) is refused while the run still records, as INVALID_REFERENCE naming the stop and the run's sentence, because the stop the history's journal holds carries the withdrawal; fails_when=the withdrawal reaches the history only at the seal, so the save is written and saved learning presents a second test's pause as the cited test's observation until then; why_new=pass 1 withdrew the stops in the run's memory only, and its test above refused such a stop only once the run was sealed; seam=none (the owned run is a fake whose stops carry the withdrawal as OwnedNodeTestRun's do); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=which pause the owned run withdraws at (ownedNodeTestRunBun tests)
test('a save the chat sends at a Bun run’s pause after the run withdrew its stops is refused while the run records, naming the stop and the run’s sentence', async () => {
  // Arrange
  const runTimeRefusal =
    "Bun had entered 2 tests of src/theme.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    withdrawsAtStop: { stop: 0, reason: runTimeRefusal },
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    const explained = await run.service
      .explainNodeHistory({
        studyId,
        expectedRevision: 0,
        content: materialCiting({
          type: 'stop',
          sequence: 2,
          sourceHash: record.nodeStops![0]!.source.hash,
        }),
      })
      .then(
        () => 'saved',
        (error: unknown) =>
          error instanceof StudyError
            ? { code: error.code, message: error.message }
            : error,
      )
    const state = run.service.state(record)

    // Assert
    assert.equal(state.nodeTest?.historyStatus, 'recording')
    assert.deepEqual(explained, {
      code: 'INVALID_REFERENCE',
      message: `codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (Bun had entered 2 tests of src/theme.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference. (history codebook://node-history/${studyId})`,
    })
  } finally {
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 2 second-test-withdrawal-in-memory on the live read: learning the chat saved at a Bun run's first stop, citing that stop, is named in the learning-material resource's withdrawnCitations as soon as the run withdrew its stops at its second stop (a second test Bun entered reached it), while the run still records, so the agent saves the material again at that revision; the withdrawal reaches every stop of the run, the earlier one too; fails_when=the resource answers the material as it was saved until the seal, or names only the stop the withdrawal was journaled with; why_new=pass 1 withdrew the stops only at the seal; seam=none (the owned run is a fake whose second stop carries the withdrawal as OwnedNodeTestRun's does); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=the replay's read of such a material (it refuses it, as after a refused seal) and which pause the owned run withdraws at (ownedNodeTestRunBun tests)
test('learning saved at a Bun run’s first stop is named in withdrawnCitations once the run withdrew its stops at its second, while the run records', async () => {
  // Arrange
  const runTimeRefusal =
    "Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    stops: 2,
    withdrawsAtStop: { stop: 1, reason: runTimeRefusal },
  })
  try {
    const { record, studyId } = await run.start()
    await run.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: record.nodeStops![0]!.source.hash,
      }),
    })
    const continued = await continueCurrentPause(run.service, record)

    // Act
    const material = await learningMaterialResourceOf(run.service, studyId)

    // Assert
    assert.equal(continued, 'continued')
    assert.equal(run.service.state(record).nodeTest?.historyStatus, 'recording')
    assert.deepEqual(
      {
        revision: material.revision,
        withdrawnCitations: material.withdrawnCitations,
      },
      {
        revision: 1,
        withdrawnCitations: [
          {
            stepId: 'step-one',
            sequence: 2,
            reason:
              "Saved learning step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.",
          },
        ],
      },
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 2 outside voice in the service: a Bun run whose stop paused with its test window unread, and whose report then confirms the cited test passed, seals partial with its stops attributed to no test and the run's sentence as the history's reason, so nodeTest.captureMissing names it and no saved learning claims a beforeAll hook's values as the test's; fails_when=the seal asks for complete beside the mark (the writer refuses that, so the history fails to seal with HISTORY_SEAL_FAILED) or seals complete without it; why_new=no run kept a withdrawal through a passing result before the unread window's; seam=none (the owned run is a fake that keeps the withdrawal through its report as OwnedNodeTestRun does); no_claim=when the owned run keeps it (ownedNodeTestRunBun tests)
test('a Bun run whose stop paused with its test window unread seals partial with its stops attributed to no test although its report confirms the cited test passed', async () => {
  // Arrange
  const unreadWindow =
    "Codebook could not read whether the cited test of src/theme.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    withdrawsAtStop: { stop: 0, reason: unreadWindow, keptAfterReport: true },
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    await run.service.stop({
      instanceId: run.service.instanceId,
      runId: record.id,
    })
    const state = run.service.state(record)
    const history = await run.service.nodeHistoryStore!.read(studyId)

    // Assert
    assert.equal(continued, 'continued')
    assert.equal(state.error, undefined)
    assert.equal(state.nodeTest?.testResult, 'passed')
    assert.equal(state.nodeTest?.historyStatus, 'partial')
    assert.equal(history.reason, unreadWindow)
    assert.deepEqual(history.seal?.unattributedStops, {
      reason: unreadWindow,
    })
    assert.deepEqual(state.nodeTest?.captureMissing, [
      { kind: 'stop-attribution', reason: unreadWindow },
    ])
  } finally {
    await run.harness.close()
  }
})

// Value: protects=crf#32: the agent reads why a cited stop of a Bun run is withdrawn without being sent to a report problem that never happened: learning saved at the first stop is named in withdrawnCitations once the second stop paused with its test window unread, and, after Bun's report confirmed the cited test passed and the history sealed, a save of that step is refused, both as a stop Codebook could not attribute to the cited test, with the run's sentence; fails_when=either sentence still says the stop belongs to a run whose test report could not confirm that exactly the cited test ran, although the report confirmed it; why_new=the sentence was worded when only a refused report withdrew a run's stops, and every test that read it cited a stop a report or a second test withdrew; seam=none (the owned run is a fake that keeps the withdrawal through its report as OwnedNodeTestRun does); no_claim=when the owned run withdraws the stops (ownedNodeTestRunBun tests)
test('a step citing a stop of a passing Bun run whose test window was unread is named as a stop Codebook could not attribute to the cited test, never as one its report could not confirm', async () => {
  // Arrange
  const unreadWindow =
    "Codebook could not read whether the cited test of src/theme.test.ts was running when declared stop 2 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    stops: 2,
    withdrawsAtStop: { stop: 1, reason: unreadWindow, keptAfterReport: true },
  })
  try {
    const { record, studyId } = await run.start()
    const citingFirstStop = materialCiting({
      type: 'stop',
      sequence: 2,
      sourceHash: record.nodeStops![0]!.source.hash,
    })
    await run.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: citingFirstStop,
    })
    const toSecondStop = await continueCurrentPause(run.service, record)

    // Act
    const material = await learningMaterialResourceOf(run.service, studyId)
    const toResult = await continueCurrentPause(run.service, record)
    await run.service.stop({
      instanceId: run.service.instanceId,
      runId: record.id,
    })
    const explained = await run.service
      .explainNodeHistory({
        studyId,
        expectedRevision: 1,
        content: citingFirstStop,
      })
      .then(
        () => 'saved',
        (error: unknown) =>
          error instanceof StudyError
            ? { code: error.code, message: error.message }
            : error,
      )

    // Assert
    assert.equal(toSecondStop, 'continued')
    assert.equal(toResult, 'continued')
    assert.equal(run.service.state(record).nodeTest?.testResult, 'passed')
    assert.deepEqual(material.withdrawnCitations, [
      {
        stepId: 'step-one',
        sequence: 2,
        reason:
          "Saved learning step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (Codebook could not read whether the cited test of src/theme.test.ts was running when declared stop 2 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.",
      },
    ])
    assert.deepEqual(explained, {
      code: 'INVALID_REFERENCE',
      message: `codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (Codebook could not read whether the cited test of src/theme.test.ts was running when declared stop 2 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference. (history codebook://node-history/${studyId})`,
    })
  } finally {
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 3 demonstrated-despite-withdrawal: a Bun run whose stop paused with its test window unread, and whose report then confirms the cited test passed, keeps nodeTest.testResult passed but never reads demonstrated in finalOutcome while its stops are attributed to no test: partial once the test passed, before its seal and after it; fails_when=the live outcome reads only the completion, the exit and the run's error, so a passing test whose only stop a beforeAll hook may have made reads demonstrated although no stop shows the declared behavior; why_new=pass 2 sealed such a run partial while its outcome never read the withdrawal; seam=none (the owned run is a fake that keeps the withdrawal through its report as OwnedNodeTestRun does); no_claim=a Vitest run (its report's refusals always fail the run), and the study outcomes, which follow the seal as before
test('a passing Bun run whose stops are attributed to no test reads partial in finalOutcome, never demonstrated, while its test reads passed', async () => {
  // Arrange
  const unreadWindow =
    "Codebook could not read whether the cited test of src/theme.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    withdrawsAtStop: { stop: 0, reason: unreadWindow, keptAfterReport: true },
  })
  try {
    const { record } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    const passed = run.service.state(record)
    const sealed = await run.service.stop({
      instanceId: run.service.instanceId,
      runId: record.id,
    })

    // Assert
    assert.equal(continued, 'continued')
    assert.deepEqual(
      {
        finalOutcome: passed.finalOutcome,
        testResult: passed.nodeTest?.testResult,
        historyStatus: passed.nodeTest?.historyStatus,
      },
      {
        finalOutcome: 'partial',
        testResult: 'passed',
        historyStatus: 'recording',
      },
    )
    assert.deepEqual(
      {
        finalOutcome: sealed.finalOutcome,
        studyOutcome: sealed.studyOutcome,
        testResult: sealed.nodeTest?.testResult,
        historyStatus: sealed.nodeTest?.historyStatus,
      },
      {
        finalOutcome: 'partial',
        studyOutcome: 'partial',
        testResult: 'passed',
        historyStatus: 'partial',
      },
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 3 outside-withdrawal-lost-on-recovery in the service, while the run records: a codebook_explain_node_history save the chat sends while a Bun run runs on after it withdrew its stops at a pause it resumed outside the cited test (an afterAll hook reached the second stop's line once two matched tests ran) is refused as INVALID_REFERENCE naming the first stop and the run's sentence, and the history resource asks no step for that stop and lists the stop attribution as missing, although no stop was captured after the withdrawal; fails_when=the withdrawal reaches the history's journal only with a stop captured after it, so until the seal the first stop is saved as the cited test's observation and still asked for; why_new=pass 2 journaled the withdrawal only with the stops captured after it; seam=none (the owned run is a fake that journals the withdrawal as OwnedNodeTestRun does); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=which pause the owned run withdraws at (ownedNodeTestRunBun tests)
test('a save the chat sends while a Bun run runs on after withdrawing its stops at a pause it resumed is refused, and the history asks no step for the stop', async () => {
  // Arrange
  const secondTest =
    "Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    stops: 2,
    withdrawsWhileAdvancing: secondTest,
  })
  try {
    const { record, studyId } = await run.start()
    const continuing = continueCurrentPause(run.service, record)
    await run.advanceWithdrew

    // Act
    const explained = await run.service
      .explainNodeHistory({
        studyId,
        expectedRevision: 0,
        content: materialCiting({
          type: 'stop',
          sequence: 2,
          sourceHash: record.nodeStops![0]!.source.hash,
        }),
      })
      .then(
        () => 'saved',
        (error: unknown) =>
          error instanceof StudyError
            ? { code: error.code, message: error.message }
            : error,
      )
    const summary = await run.service.nodeHistoryStore!.summarize(studyId)
    run.releaseAdvance()
    await continuing

    // Assert
    assert.deepEqual(explained, {
      code: 'INVALID_REFERENCE',
      message: `codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference. (history codebook://node-history/${studyId})`,
    })
    assert.deepEqual(
      {
        status: summary?.status,
        learningMissing: summary?.learningMissing,
        captureMissing: summary?.captureMissing,
      },
      {
        status: 'recording',
        learningMissing: [{ kind: 'summary' }],
        captureMissing: [{ kind: 'stop-attribution', reason: secondTest }],
      },
    )
  } finally {
    run.releaseAdvance()
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 3 outside-withdrawal-lost-on-recovery after the run's window is gone: a Bun run that withdrew its stops at a pause it resumed outside the cited test, after its first stop, and whose history then could not be sealed (as when its window closes first) leaves an interrupted history whose journal keeps the withdrawal: a window opened afterwards refuses a step that cites the first stop as INVALID_REFERENCE naming the run's sentence, and its summary asks no step for that stop and lists the stop attribution and the execution as missing; fails_when=only a stop captured after the withdrawal carries it into the journal, so the recovered history keeps the first stop citable for good; why_new=pass 2 journaled the withdrawal only with the stops captured after it; seam=none (the seal is made to fail as a full disk fails it, and the owned run is a fake that journals the withdrawal as OwnedNodeTestRun does); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=a seal that lands (it decides alone: nodeTestHistoryUnattributedStops tests)
test('a Bun run that withdrew its stops at a pause it resumed and whose seal then failed leaves an interrupted history that refuses its first stop', async () => {
  // Arrange
  const secondTest =
    "Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    stops: 2,
    withdrawsWhileAdvancing: secondTest,
  })
  try {
    const { record, studyId } = await run.start()
    const stopHash = record.nodeStops![0]!.source.hash
    // The seal fails as a full disk fails it, so the history stays the interrupted prefix a window closed before its seal leaves.
    record.nodeHistoryWriter!.finish = () =>
      Promise.reject(new Error('The disk is full.'))
    const continuing = continueCurrentPause(run.service, record)
    await run.advanceWithdrew
    run.releaseAdvance()
    await continuing
    await waitUntil(() => record.stopped, 'the run released after its exit')

    // Act
    const reopened = new NodeTestHistoryStore(
      join(run.harness.directory, '.learning'),
      '0'.repeat(64),
    )
    const history = await reopened.read(studyId)
    const refusal = await reopened
      .saveLearningMaterial(
        studyId,
        0,
        materialCiting({ type: 'stop', sequence: 2, sourceHash: stopHash }),
      )
      .then(
        () => 'saved',
        (error: unknown) =>
          error instanceof StudyError
            ? { code: error.code, message: error.message }
            : error,
      )
    const summary = await reopened.summarize(studyId)

    // Assert
    assert.equal(history.status, 'interrupted')
    assert.deepEqual(refusal, {
      code: 'INVALID_REFERENCE',
      message:
        "codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.",
    })
    assert.deepEqual(
      {
        learningMissing: summary?.learningMissing,
        captureMissing: summary?.captureMissing,
      },
      {
        learningMissing: [{ kind: 'summary' }],
        captureMissing: [
          { kind: 'stop-attribution', reason: secondTest },
          { kind: 'execution' },
        ],
      },
    )
  } finally {
    run.releaseAdvance()
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 3 report-refusal-only-in-memory in the service: a Bun run whose report, read at the test's end, refused the cited test (two tests matched its pattern) while Bun exited 1, and whose history then could not be sealed (as when its window closes first), leaves an interrupted history whose journal keeps the report's refusal: a window opened afterwards refuses a step that cites the stop as INVALID_REFERENCE naming the report's sentence, and its summary asks no step for the stop and lists the stop attribution as missing; fails_when=the report's refusal reaches the history only with the seal, so a failed seal or a window closed before it leaves a recoverable journal whose stop reads as the cited test's observation, although Codebook had read the report that refutes it; why_new=the refusal lived only in the run's memory until the seal; seam=none (the seal is made to fail as a full disk fails it, and the owned run is a fake that journals the refusal as OwnedNodeTestRun does); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=a seal that lands (the tests above), and when the owned run journals it (ownedNodeTestRunBun tests)
test('a Bun run whose report refused the cited test and whose seal then failed leaves an interrupted history that refuses its stop', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: BUN_TWO_TESTS,
    journalsRefusalAtCompletion: true,
    complete: async () => ({
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\n',
      elapsedMs: 40,
      reportFailure: BUN_TWO_TESTS,
    }),
  })
  try {
    const { record, studyId } = await run.start()
    const stopHash = record.nodeStops![0]!.source.hash
    // The seal fails as a full disk fails it, so the history stays the interrupted prefix a window closed before its seal leaves.
    record.nodeHistoryWriter!.finish = () =>
      Promise.reject(new Error('The disk is full.'))
    await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')

    // Act
    const reopened = new NodeTestHistoryStore(
      join(run.harness.directory, '.learning'),
      '0'.repeat(64),
    )
    const history = await reopened.read(studyId)
    const refusal = await reopened
      .saveLearningMaterial(
        studyId,
        0,
        materialCiting({ type: 'stop', sequence: 2, sourceHash: stopHash }),
      )
      .then(
        () => 'saved',
        (error: unknown) =>
          error instanceof StudyError
            ? { code: error.code, message: error.message }
            : error,
      )
    const summary = await reopened.summarize(studyId)

    // Assert
    assert.equal(history.status, 'interrupted')
    assert.deepEqual(refusal, {
      code: 'INVALID_REFERENCE',
      message:
        'codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
    })
    assert.deepEqual(
      {
        learningMissing: summary?.learningMissing,
        captureMissing: summary?.captureMissing,
      },
      {
        learningMissing: [{ kind: 'summary' }, { kind: 'result' }],
        captureMissing: [{ kind: 'stop-attribution', reason: BUN_TWO_TESTS }],
      },
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=/gstack-ship pass 3 report-refusal-only-in-memory, the sanitized refusal: the report's refusal a Bun run hands over is journaled as the seal would mark it, sanitized, so a home folder it names reads ~ in the history's storage-only entry and in a recovered history's capture gap, and the run's events list does not list the hand-over; fails_when=the journal keeps the raw sentence, so a private path of the learner's machine reaches the saved history, its summary and the chat, or the run's events list gains an event no help describes; why_new=the refusal reached the history only with the seal, which sanitized it; seam=none (the seal is made to fail as a full disk fails it, and the owned run is a fake that journals the refusal as OwnedNodeTestRun does); no_claim=the run's other private roots (sanitizeCause tests)
test('the report’s refusal a Bun run journals reads sanitized in its history, and the run’s events list does not list it', async () => {
  // Arrange
  const unreadable = `Bun's test report could not be read: EACCES: permission denied, open '${join(homedir(), 'codebook-report.xml')}'.`
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: unreadable,
    journalsRefusalAtCompletion: true,
    complete: async () => ({
      exitCode: 1,
      signal: null,
      output: '0 pass\n1 fail\n',
      elapsedMs: 40,
      reportFailure: unreadable,
    }),
  })
  try {
    const { record, studyId } = await run.start()
    // The seal fails as a full disk fails it, so the journal's own entry is all that withdraws the stop.
    record.nodeHistoryWriter!.finish = () =>
      Promise.reject(new Error('The disk is full.'))
    await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')

    // Act
    const reopened = new NodeTestHistoryStore(
      join(run.harness.directory, '.learning'),
      '0'.repeat(64),
    )
    const history = await reopened.read(studyId)
    const summary = await reopened.summarize(studyId)

    // Assert
    assert.deepEqual(
      history.entries.flatMap((entry) =>
        entry.type === 'stops-unattributed' ? [entry.reason] : [],
      ),
      [
        "Bun's test report could not be read: EACCES: permission denied, open '~/codebook-report.xml'.",
      ],
    )
    assert.deepEqual(summary?.captureMissing, [
      {
        kind: 'stop-attribution',
        reason:
          "Bun's test report could not be read: EACCES: permission denied, open '~/codebook-report.xml'.",
      },
    ])
    assert.deepEqual(
      (record.nodeEvents ?? []).filter(
        (event) => event.type === 'node-test.stops-unattributed',
      ),
      [],
    )
  } finally {
    await run.harness.close()
  }
})

// protects=F3's one rule for learning saved while a Bun run still recorded: once the refused seal attributes the stops to no test, the run resource counts the earlier step that cites a stop as the store does, as no material, so nodeTest.learningCoverage and learningMissing agree with the history resource and Saved studies; fails_when=the run resource still counts the earlier material (coverage partial with the summary explained) while the store no longer reads it; no_claim=the store's own refusal (nodeTestHistoryUnattributedStops tests)
test('learning saved at a Bun run’s pause that cites its stop counts as none in the run resource once the refused seal attributes the stops to no test', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: BUN_TWO_TESTS,
    complete: async () => ({
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\n',
      elapsedMs: 40,
      reportFailure: BUN_TWO_TESTS,
    }),
  })
  try {
    const { record, studyId } = await run.start()
    await run.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: record.nodeStops![0]!.source.hash,
      }),
    })

    // Act
    await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')
    const state = run.service.state(record)
    const summary = await run.service.nodeHistoryStore!.summarize(studyId)

    // Assert
    assert.deepEqual(
      {
        learningCoverage: state.nodeTest?.learningCoverage,
        learningMissing: state.nodeTest?.learningMissing,
      },
      {
        learningCoverage: 'none',
        learningMissing: [{ kind: 'summary' }, { kind: 'result' }],
      },
    )
    assert.deepEqual(
      {
        learningCoverage: summary?.learningCoverage,
        learningMissing: summary?.learningMissing,
      },
      {
        learningCoverage: 'none',
        learningMissing: [{ kind: 'summary' }, { kind: 'result' }],
      },
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=F3's recovery for learning saved at a Bun run's pause that cites its stop: once the refused seal attributes the stops to no test, the history's learning-material resource still answers revision 1 and names the step that cites the withdrawn stop, so the agent's next codebook_explain_node_history, sent with that revision and citing the output only, saves revision 2; fails_when=the resource refuses the whole material with INVALID_REFERENCE, so the agent has no expectedRevision to send (a save at 0 answers IDEMPOTENCY_CONFLICT, whose recovery, re-reading the material, fails again), or it hides which step no longer counts; why_new=/gstack-ship pass 1 (specialist api-contract, native adversarial): the tests read such a material through the store's replay read only, never through the agent's resource; seam=none; why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=the Study pane's read of such a material (it still refuses it: nodeTestHistoryUnattributedStops tests) and the coverage of the new revision
test('a refused Bun run’s learning-material resource still answers the revision whose step cites a withdrawn stop, and a save at that revision citing the output succeeds', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    refusal: BUN_TWO_TESTS,
    complete: async () => ({
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\n',
      elapsedMs: 40,
      reportFailure: BUN_TWO_TESTS,
    }),
  })
  try {
    const { record, studyId } = await run.start()
    await run.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: record.nodeStops![0]!.source.hash,
      }),
    })
    await continueCurrentPause(run.service, record)
    await waitUntil(() => record.stopped, 'the refused run released')

    // Act
    const material = await learningMaterialResourceOf(run.service, studyId)
    const saved = await run.service.explainNodeHistory({
      studyId,
      expectedRevision: material.revision,
      content: materialCiting({
        type: 'output',
        sequence: 1,
        channel: 'stdout',
      }),
    })

    // Assert
    assert.deepEqual(
      {
        revision: material.revision,
        withdrawnCitations: material.withdrawnCitations,
      },
      {
        revision: 1,
        withdrawnCitations: [
          {
            stepId: 'step-one',
            sequence: 2,
            reason:
              'Saved learning step step-one: sequence 2 is a stop at src/theme.ts:1 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in src/theme.test.ts: ["theme","switches to dark"], ["theme switches","to dark"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
          },
        ],
      },
    )
    assert.equal(saved.revision, 2)
  } finally {
    await run.harness.close()
  }
})

// Value: protects=a Bun run whose report shows the cited test failed while Bun exited 0 is recorded with both facts, as a test that exits 1 is: its history's result entry keeps exit code 0 beside the report's failed verdict, the run resource's nodeTest.testResult and the history's Saved studies verdict read failed with exit code 0, the reopened replay's status line and result locator say "Test failed · exit code 0", the history seals partial because the test did not pass, and the continuation ends without an error of its own; fails_when=the result entry keeps exit code 0 alone, so the history, Saved studies and the replay read passed, or the run throws the confirmed result away, leaving no result entry; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P2): no test recorded a failed verdict beside exit code 0; seam=none; no_claim=how the owned run reads Bun's report (ownedNodeTestRunBun tests) and the Study pane's drawing
test('a Bun run whose report shows the cited test failed while Bun exited 0 records the failed result with exit code 0 in its history and replay', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    complete: async () => BUN_FAILED_DESPITE_EXIT_ZERO,
  })
  try {
    const { record, studyId } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    await run.service.stop({
      instanceId: run.service.instanceId,
      runId: record.id,
    })
    const state = run.service.state(record)
    const history = await run.service.nodeHistoryStore!.read(studyId)
    const summary = await run.service.nodeHistoryStore!.summarize(studyId)
    const shown = sanitizeNodeTestHistory(history)
    const replayAtResult = projectNodeTestSection({
      history: shown,
      selected: shown.entries.find((entry) => entry.type === 'result'),
      selectedStopVerified: true,
      applicationClosed: false,
    })

    // Assert
    assert.equal(continued, 'continued')
    assert.equal(state.error, undefined)
    assert.deepEqual(
      history.entries.find((entry) => entry.type === 'result'),
      {
        type: 'result',
        sequence: 3,
        elapsedMs: 40,
        exitCode: 0,
        signal: null,
        outputTail: ' 0 pass\n 1 fail\n',
        reportStatus: 'failed',
      },
    )
    assert.equal(state.nodeTest?.testResult, 'failed')
    assert.deepEqual(
      { verdict: summary?.verdict, testResult: summary?.testResult },
      { verdict: 'Test failed · exit code 0', testResult: 'failed' },
    )
    assert.deepEqual(
      {
        status: replayAtResult.status,
        position: replayAtResult.position,
      },
      {
        status:
          'Test failed · exit code 0 · capture partial · 0 of 1 stops explained',
        position: 'Result · Test failed · exit code 0 · 0.04 s',
      },
    )
    assert.equal(
      history.reason,
      'The test did not pass: Test failed · exit code 0.',
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=an agent reading a Bun run's events list (the run resource's eventsUri) tells a failed test that Bun exited 0 from a pass: the service publishes the run's node-test.result event with the report's verdict reportStatus failed beside exit code 0, and still without the run's output or time; fails_when=the service keeps only the exit code and the signal of the result event, which reads as a pass to a consumer of the events list; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice): no service test journaled a result event, so the event whitelist that dropped the report's verdict went unseen; seam=none; no_claim=that the owned run journals the verdict (ownedNodeTestRunBun tests) and what the saved history's events list answers (nodeTestHistoryLeanEvents tests)
test('a Bun run whose report shows the cited test failed while Bun exited 0 names reportStatus failed beside exit code 0 in its events list', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    complete: async () => BUN_FAILED_DESPITE_EXIT_ZERO,
    resultEvent: {
      exitCode: 0,
      signal: null,
      elapsedMs: 40,
      output: ' 0 pass\n 1 fail\n',
      reportStatus: 'failed',
    },
  })
  try {
    const { record } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    const resource = await readResource(
      run.service,
      run.service.state(record).eventsUri,
    )
    if (!('text' in resource))
      throw new Error('The events list answered no text.')
    const events: Array<{ type: string; detail?: unknown }> = JSON.parse(
      resource.text,
    ).events

    // Assert
    assert.equal(continued, 'continued')
    assert.deepEqual(
      events
        .filter((event) => event.type === 'node-test.result')
        .map((event) => event.detail),
      [{ exitCode: 0, signal: null, reportStatus: 'failed' }],
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=an agent reading a Bun run's events list (the run resource's eventsUri) learns which declared stop paused outside the cited test, how many tests Bun had entered then and whether Codebook resumed that pause or left it to the learner, and why a pause's test window could not be read, as the run journals node-test.stop-outside-test and node-test.test-window-unconfirmed; fails_when=either event reaches the events list as { omitted: true }, so the agent sees that such a pause happened but not which stop, whether it waits for the learner's Continue, or why the window was unconfirmed; why_new=Cycle 0156 /gstack-ship pass 2 (specialist api-contract): the run's harness tests read only the run's raw record, and no service test read these two events through the service's event list; seam=none; no_claim=when the run journals them (ownedNodeTestRunBun tests) and what the real test bootstrap answers (the real-Bun tests)
test('a Bun run’s events list names the stop, the tests entered and the resume of a pause outside the cited test, and why a test window was unconfirmed', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    eventsBeforeFirstStop: [
      {
        type: 'node-test.stop-outside-test',
        detail: { index: 0, testsEntered: 0, resumed: true },
      },
      {
        type: 'node-test.test-window-unconfirmed',
        detail: {
          index: 0,
          reason: "Timed out waiting for the cited test's window",
        },
      },
    ],
  })
  try {
    // Act
    const { record } = await run.start()
    const resource = await readResource(
      run.service,
      run.service.state(record).eventsUri,
    )
    if (!('text' in resource))
      throw new Error('The events list answered no text.')
    const events: Array<{ type: string; detail?: unknown }> = JSON.parse(
      resource.text,
    ).events

    // Assert
    assert.deepEqual(
      events
        .filter(
          (event) =>
            event.type === 'node-test.stop-outside-test' ||
            event.type === 'node-test.test-window-unconfirmed',
        )
        .map((event) => ({ type: event.type, detail: event.detail })),
      [
        {
          type: 'node-test.stop-outside-test',
          detail: { index: 0, testsEntered: 0, resumed: true },
        },
        {
          type: 'node-test.test-window-unconfirmed',
          detail: {
            index: 0,
            reason: "Timed out waiting for the cited test's window",
          },
        },
      ],
    )
  } finally {
    await run.harness.close()
  }
})

// Value: protects=B5 (Cycle 0157 /gstack-ship pass 2, Codex structured review and the core review, P2): an agent reading a test run's events list (the run resource's eventsUri) reads why the debugger refused the final Continue that the run took for an accepted one, and when, as the run journals node-test.final-continue-refused: the debugger's words with the home folder shown as ~, and elapsedMs as journaled; fails_when=the event reaches the events list as { omitted: true }, so the agent sees that a refusal happened but neither its words nor its time, or the words name the learner's home folder; why_new=the run's harness tests read only the run's raw journal, and the service listed this event without its detail; why_changed=final-range CodeRabbit CLI item 12: the expected words name the path after ~ with the platform's separators (join), since the mask replaces only the home folder, so the test also holds on Windows, where the rest of the path keeps its backslashes; seam=none; no_claim=when the run journals the event (ownedNodeTestRunBun and ownedNodeTestRun tests), and the words of a real refusal, which js-debug answers as "Unable to resume" without a path (the path here exercises the mask)
test('a test run’s events list names the debugger’s words, with the home folder masked, and the time of a final Continue refused after the test process ended', async () => {
  // Arrange
  const run = await refusalRunHarness({
    adapter: 'bun-test',
    eventsAtCompletion: [
      {
        type: 'node-test.final-continue-refused',
        detail: {
          reason: `Unable to resume: the inspector of ${join(homedir(), 'repo', 'packages', 'app')} closed.`,
          elapsedMs: 38.5,
        },
      },
    ],
  })
  try {
    const { record } = await run.start()

    // Act
    const continued = await continueCurrentPause(run.service, record)
    const resource = await readResource(
      run.service,
      run.service.state(record).eventsUri,
    )
    if (!('text' in resource))
      throw new Error('The events list answered no text.')
    const events: Array<{ type: string; detail?: unknown }> = JSON.parse(
      resource.text,
    ).events

    // Assert
    assert.equal(continued, 'continued')
    assert.deepEqual(
      events
        .filter((event) => event.type === 'node-test.final-continue-refused')
        .map((event) => event.detail),
      [
        {
          reason: `Unable to resume: the inspector of ${join('~', 'repo', 'packages', 'app')} closed.`,
          elapsedMs: 38.5,
        },
      ],
    )
  } finally {
    await run.harness.close()
  }
})
