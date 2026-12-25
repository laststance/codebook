import assert from 'node:assert/strict'
import fsPromises, { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { RUST_TEST_HISTORY_DIRECTORY } from '../constants'
import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestHistoryEntryInput } from '../rustTestHistorySchemas'
import { buildRustTestHistoryHeader } from '../utils/buildRustTestHistoryHeader'
import { describeRustTestEndRegion } from '../utils/describeRustTestEnd'
import {
  acceptRustTestEntry,
  newNodeServerJournalProgress,
} from '../utils/nodeServerJournalRules'
import { parseRustTestOutput } from '../utils/parseRustTestOutput'
import { readRustTestHistoryResource } from '../utils/readRustTestHistoryResource'

import { runScriptHistory } from './utils/nodeScriptHistoryFixture'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  RUST_PASSED_VERDICT,
  RUST_SOURCE_PATH,
  RUST_SOURCE_TEXT,
  RUST_TARGET_FACTS,
  RUST_TEST_NAME,
  runRustTestHistory,
  rustStopCapture,
  rustStopSnapshot,
  rustTestConfiguration,
  rustTestMaterialCiting,
  startRustTestRecorder,
} from './utils/rustTestHistoryFixture'

before(async () => {
  await realProcessStart(process.pid)
})

const SOURCE_HASH = sha256(RUST_SOURCE_TEXT)
/** A provider key the secret masks know by its prefix, built at run time so no key-shaped literal sits in the source. */
const GITHUB_TOKEN = `ghp_${'a1B2'.repeat(9)}`

/** Reads the one Rust test history's summary the repository lists. */
async function onlyRustSummary(repository: NodeHistoryRepository) {
  const { rustTests } = await repository.listByProfile()
  assert.equal(rustTests.length, 1)
  return rustTests[0]!
}

/** Parses the JSON a one-page history resource carries in its `content`. */
function readPageContent(
  resource: Awaited<ReturnType<typeof readRustTestHistoryResource>>,
) {
  assert.ok('text' in resource)
  return JSON.parse(JSON.parse(resource.text).content)
}

/** Reads the three files of a Rust history's folder as they are on disk. */
async function readHistoryFiles(learningDirectory: string, studyId: string) {
  const folder = join(learningDirectory, RUST_TEST_HISTORY_DIRECTORY, studyId)
  const [header, events, sealed] = await Promise.all(
    ['header.json', 'events.jsonl', 'sealed.json'].map((file) =>
      readFile(join(folder, file), 'utf8'),
    ),
  )
  return { header: header!, events: events!, sealed: sealed! }
}

// protects=a whole Rust run (target, output, two stops, a passing exit) becomes a complete replay whose summary names the test, the package and target Cargo resolved, the outcome and the stops; fails_when=the seal reads partial, the summary loses the target entry's or the end's fields, or the stops are miscounted; no_claim=the Library row's words
test('a Rust test run with its target, output, two stops and a passing exit seals complete and its summary reads the test, package, outcome and stops', async (context) => {
  // Arrange
  const end = {
    kind: 'exited' as const,
    verdict: RUST_PASSED_VERDICT,
    stopsReached: [0, 1],
    stopsNotReached: [],
  }

  // Act
  const { repository } = await runRustTestHistory(context, {
    stops: [{ index: 0 }, { index: 1 }],
    output: ['running 1 test\n'],
    end,
  })
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.status, 'complete')
  assert.equal(summary.captureComplete, true)
  assert.equal(summary.testName, 'tests::closest_match_finds_typo')
  assert.equal(summary.testFile, 'src/levenshtein.rs')
  assert.equal(summary.packageName, 'fallow-types')
  assert.deepEqual(summary.target, { kind: 'lib', name: 'fallow_types' })
  assert.equal(summary.endKind, 'exited')
  assert.equal(summary.outcome, 'passed')
  assert.equal(summary.exitCode, 0)
  assert.equal(summary.declaredStopCount, 2)
  assert.equal(summary.reachedStopCount, 2)
  assert.equal(summary.stopCount, 2)
})

// protects=a run stopped (codebook_stop, Save at a pause, window close) seals a partial replay that says it was stopped; fails_when=a history sealed without the run's end reads complete or names another end reason; no_claim=who stopped it
test('a Rust history sealed without the run end reads partial as RUN_STOPPED', async (context) => {
  // Arrange
  const script = { stops: [{ index: 0 }] }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.status, 'partial')
  assert.equal(summary.endKind, 'stopped')
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    ['RUST_TEST_HISTORY_RUN_STOPPED'],
  )
})

// protects=the whole-run deadline's seal reads as the run's failure naming run-deadline, not as a stop; fails_when=the seal cause is ignored, its reason word is lost, or the end reads stopped; no_claim=when the service accepts the deadline
test('a Rust history sealed with the deadline cause reads partial as RUN_FAILED naming run-deadline', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0 }],
    sealCause: {
      failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.endKind, 'failed')
  assert.deepEqual(summary.captureMissing, [
    {
      code: 'RUST_TEST_HISTORY_RUN_FAILED',
      params: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
      text: 'The run failed with RUST_TEST_FAILED (reason run-deadline) before the test ended on its own.',
    },
  ])
})

// protects=a required value the debugger could not read keeps the replay partial and names its path; fails_when=an unread value is dropped or the seal reads complete; no_claim=why the debugger could not read it
test('a stop with an unread required value seals partial naming the value path', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0, unavailable: ['value:candidates'] }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.deepEqual(summary.captureMissing, [
    {
      code: 'RUST_TEST_HISTORY_VALUE_UNAVAILABLE',
      params: { path: 'value:candidates', stop: 1, hit: 1 },
      text: 'value:candidates at stop 1 could not be read.',
    },
  ])
})

// protects=a stop whose Locals the debugger did not list in time is not a presentable stop, read from the snapshot's structure; fails_when=a scope with a reason and no variable counts as recorded; no_claim=the bound that made the list miss its time
test('a stop whose Locals were not listed seals partial as SNAPSHOT_MISSING', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0, snapshot: 'locals-not-listed' as const }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    ['RUST_TEST_HISTORY_SNAPSHOT_MISSING'],
  )
})

// protects=no sentence decides completeness: a whole snapshot that carries a limitation still seals complete and keeps the limitation for the replay; fails_when=a limitation text makes the seal partial or is dropped from the stored stop; no_claim=which limitations the capture writes
test('a whole snapshot that carries a limitation sentence seals complete and the stored stop keeps the limitation', async (context) => {
  // Arrange
  const script = {
    stops: [
      {
        index: 0,
        limitations: ['The stack below these frames was not recorded.'],
      },
    ],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)
  const history = await repository.rustTestHistories.read(studyId)
  const stop = history.entries.find((entry) => entry.type === 'stop')

  // Assert
  assert.equal(summary.status, 'complete')
  assert.deepEqual(stop?.type === 'stop' && stop.debuggerSnapshot.limitations, [
    'Values were recorded for the stopped function only.',
    'The stack below these frames was not recorded.',
  ])
})

// protects=a stop the run published without a snapshot (its source text could not be verified) is stored and named twice: no debugger state, no source; fails_when=the stop is dropped, fails the history, or reads complete; no_claim=why the capture gave none
test('a stop without a snapshot seals partial as SNAPSHOT_MISSING and SOURCE_UNAVAILABLE', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0, snapshot: 'none' as const }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    [
      'RUST_TEST_HISTORY_SNAPSHOT_MISSING',
      'RUST_TEST_HISTORY_SOURCE_UNAVAILABLE',
    ],
  )
})

// protects=a result libtest's output could not confirm reads partial with the parser's reason; fails_when=an unverified verdict seals complete or loses its reason; no_claim=the parser's rules
test('an unverified verdict seals partial with the verdict reason', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0 }],
    end: {
      kind: 'exited' as const,
      verdict: {
        outcome: 'unverified' as const,
        exitCode: null,
        passed: 0,
        failed: 0,
        ignored: 0,
        ranCount: null,
        reason: 'The Rust test process ended without reporting an exit code.',
      },
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.outcome, 'unverified')
  assert.deepEqual(summary.captureMissing, [
    {
      code: 'RUST_TEST_HISTORY_VERDICT_UNVERIFIED',
      params: {
        reason: 'The Rust test process ended without reporting an exit code.',
      },
      text: "The test's result could not be verified: The Rust test process ended without reporting an exit code.",
    },
  ])
})

// protects=a failing test whose exit libtest confirmed is a complete replay, unlike a node-test failure; fails_when=a failed outcome or exit code 101 makes the seal partial; no_claim=the replay's words for a failing test
test('a failing test with a confirmed exit seals complete', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0 }],
    end: {
      kind: 'exited' as const,
      verdict: {
        outcome: 'failed' as const,
        exitCode: 101,
        passed: 0,
        failed: 1,
        ignored: 0,
        ranCount: 1,
        reason: `Test "${RUST_TEST_NAME}" failed with exit code 101.`,
      },
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.status, 'complete')
  assert.equal(summary.outcome, 'failed')
  assert.equal(summary.exitCode, 101)
})

// protects=an ignored test, whose body never ran, keeps its output and verdict but reads partial through the stops it never reached; fails_when=an ignored test seals complete or leaves no history; no_claim=libtest's ignore rules
test('an ignored test seals partial through the declared stops it never reached', async (context) => {
  // Arrange
  const script = {
    declaredStops: 2,
    output: ['test tests::closest_match_finds_typo ... ignored\n'],
    end: {
      kind: 'exited' as const,
      verdict: {
        outcome: 'ignored' as const,
        exitCode: 0,
        passed: 0,
        failed: 0,
        ignored: 1,
        ranCount: 1,
        reason: `Test "${RUST_TEST_NAME}" is marked #[ignore] and did not execute.`,
      },
      stopsReached: [],
      stopsNotReached: [0, 1],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.outcome, 'ignored')
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.text),
    [
      'Nothing was recorded at declared stop 1.',
      'Nothing was recorded at declared stop 2.',
    ],
  )
})

// protects=a run that failed before the test printed or paused leaves nothing to replay and no folder; fails_when=an empty journal is kept as a history; no_claim=what the run resource says about it
test('a Rust run with no stop and no output leaves no history folder', async (context) => {
  // Arrange
  const script = {
    end: {
      kind: 'failed' as const,
      failure: { code: 'RUST_TEST_FAILED', reason: 'launch-failed' },
      stopsReached: [],
      stopsNotReached: [0],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const { rustTests } = await repository.listByProfile()

  // Assert
  assert.equal(repository.rustTestHistories.holdsHistoryFolder(studyId), false)
  assert.deepEqual(rustTests, [])
})

// protects=the executed source is stored once per file and hash, however many stops pause in it; fails_when=each stop writes its own copy of the file; no_claim=a file whose text changed between stops
test('two stops in one file store its source text once', async (context) => {
  // Arrange
  const script = {
    stops: [{ index: 0 }, { index: 1 }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0, 1],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const history = await repository.rustTestHistories.read(studyId)

  // Assert
  assert.deepEqual(
    history.entries.map((entry) => entry.type),
    ['target', 'source', 'stop', 'stop', 'end'],
  )
})

// protects=no file of a Rust history holds a credential or a private folder: the question, the output, a frame name, a fact, a value named like a secret and the verdict's reason are all hidden and masked before they are written; fails_when=any of the three files holds the token, the private root or the secret-named value; no_claim=secrets of shapes the masks do not know
test('a token, a private root and a secret-named value reach no file of a Rust history unmasked', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const script = {
    question: `Why does closest_match keep ${GITHUB_TOKEN}?`,
    hideRoots: (text: string): string => text.replaceAll('/Users/ada', '~'),
    output: [`token ${GITHUB_TOKEN}\n`, 'reading /Users/ada/work/words.txt\n'],
    stops: [
      {
        index: 0,
        frameName: 'closest_match at /Users/ada/work',
        facts: [
          {
            path: 'word',
            mode: 'value' as const,
            display: `"${GITHUB_TOKEN}"`,
          },
        ],
        locals: [
          {
            name: 'api_key',
            value: '"hunter2-plain-value"',
            type: 'String',
            children: [],
          },
          {
            name: 'word',
            value: `"${GITHUB_TOKEN}"`,
            type: '&str',
            children: [],
          },
        ],
      },
    ],
    end: {
      kind: 'exited' as const,
      verdict: {
        outcome: 'failed' as const,
        exitCode: 101,
        passed: 0,
        failed: 1,
        ignored: 0,
        ranCount: 1,
        reason: `Test failed in /Users/ada/work with ${GITHUB_TOKEN}.`,
      },
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { studyId } = await runRustTestHistory(context, script, repository)
  const files = await readHistoryFiles(learningDirectory, studyId)
  const written = [files.header, files.events, files.sealed].join('\n')

  // Assert
  assert.equal(written.includes(GITHUB_TOKEN), false)
  assert.equal(written.includes('/Users/ada'), false)
  assert.equal(written.includes('hunter2-plain-value'), false)
  assert.equal(
    files.header.includes('Why does closest_match keep [masked]?'),
    true,
  )
  assert.equal(
    files.events.includes('Test failed in ~/work with [masked].'),
    true,
  )
})

// protects=a local the facts mask (by its path) is masked in the stored snapshot too (by its name), at the top level, as a field and inside its parent's preview; fails_when=the snapshot keeps a secret-named local's or field's value that the facts hide; no_claim=values whose names give no hint
test('a local the facts mask reads masked in the stored snapshot too, as a local, as a field and in its parent preview', async (context) => {
  // Arrange
  const script = {
    stops: [
      {
        index: 0,
        facts: [
          { path: 'api_key', mode: 'value' as const, display: '[masked]' },
          {
            path: 'config.api_key',
            mode: 'value' as const,
            display: '[masked]',
          },
        ],
        locals: [
          {
            name: 'api_key',
            value: '"hunter2-plain-value"',
            type: 'String',
            children: [],
          },
          {
            name: 'config',
            value: 'Config { api_key: "hunter2-plain-value" }',
            type: 'Config',
            children: [2],
          },
          {
            name: 'api_key',
            value: '"hunter2-plain-value"',
            type: 'String',
            children: [],
          },
        ],
      },
    ],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const history = await repository.rustTestHistories.read(studyId)
  const stop = history.entries.find((entry) => entry.type === 'stop')

  // Assert
  assert.deepEqual(
    stop?.type === 'stop' &&
      stop.debuggerSnapshot.variables.map((variable) => variable.value),
    ['[masked]', 'Config { api_key: [masked] }', '[masked]'],
  )
  assert.deepEqual(stop?.type === 'stop' && stop.facts, {
    'value:api_key': '[masked]',
    'value:config.api_key': '[masked]',
  })
})

// protects=the saved output is the run's judged line text: a line the run masked whole stays masked, and a token the caller passed unmasked is masked before it is written; fails_when=the sink changes a masked line or stores a token; no_claim=the run's own line judgment
test('an output line the run passed as masked stays masked and a token passed unmasked is stored masked', async (context) => {
  // Arrange
  const script = {
    output: ['[masked]\n', `export TOKEN=${GITHUB_TOKEN}\n`],
    stops: [{ index: 0 }],
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const history = await repository.rustTestHistories.read(studyId)

  // Assert
  assert.deepEqual(
    history.entries.flatMap((entry) =>
      entry.type === 'output' ? [entry.text] : [],
    ),
    ['[masked]\nexport TOKEN=[masked]\n'],
  )
})

// protects=every structural entry first writes the output waiting to be coalesced, so a test's last line stays before its end even while a stop write is still pending; fails_when=the end overtakes the buffered line or the line is lost; no_claim=lines the run itself delivers late
test('an exit whose last output line is still buffered keeps that line before the end, with a stop write still pending', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)
  const { recorder, studyId } = await startRustTestRecorder(repository, {
    declaredStops: 1,
  })
  recorder.sink.target(0, RUST_TARGET_FACTS)
  recorder.sink.stop(
    10,
    1,
    rustStopCapture({ index: 0 }, RUST_SOURCE_PATH),
    rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH }),
  )
  recorder.sink.output(11, 'stdout', 'test result: ok. 1 passed\n')

  // Act
  recorder.sink.end(12, {
    kind: 'exited',
    verdict: RUST_PASSED_VERDICT,
    stopsReached: [0],
    stopsNotReached: [],
  })
  await recorder.seal(undefined, 5_000)
  const history = await repository.rustTestHistories.read(studyId)

  // Assert
  assert.deepEqual(
    history.entries.map((entry) => entry.type),
    ['target', 'source', 'stop', 'output', 'end'],
  )
  assert.equal(history.status, 'complete')
})

// protects=once the service accepts the whole-run deadline its failed end stands, and an exit that arrives later is dropped without failing the history; fails_when=the late exit replaces the deadline's end, is written after it, or marks an append failure; no_claim=when the service accepts the deadline
test('a deadline that settled the end first keeps its failed end and drops a later exit without an append failure', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)
  const { recorder, studyId } = await startRustTestRecorder(repository, {
    declaredStops: 1,
  })
  recorder.sink.target(0, RUST_TARGET_FACTS)
  recorder.sink.stop(
    10,
    1,
    rustStopCapture({ index: 0 }, RUST_SOURCE_PATH),
    rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH }),
  )

  // Act
  recorder.settleEnd({
    kind: 'failed',
    failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
    stopsReached: [0],
    stopsNotReached: [],
  })
  recorder.sink.end(20, {
    kind: 'exited',
    verdict: RUST_PASSED_VERDICT,
    stopsReached: [0],
    stopsNotReached: [],
  })
  await recorder.seal(undefined, 5_000)
  const history = await repository.rustTestHistories.read(studyId)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.deepEqual(
    history.entries.flatMap((entry) =>
      entry.type === 'end' ? [entry.kind] : [],
    ),
    ['failed'],
  )
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    ['RUST_TEST_HISTORY_RUN_FAILED'],
  )
})

// protects=an exit that arrived before the deadline was accepted has ended the run, so a later deadline changes nothing; fails_when=the deadline's end replaces the exit or makes the seal partial; no_claim=the service's order of the two events
test('an exit before the deadline keeps the exited end and the later deadline changes nothing', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)
  const { recorder, studyId } = await startRustTestRecorder(repository, {
    declaredStops: 1,
  })
  recorder.sink.target(0, RUST_TARGET_FACTS)
  recorder.sink.stop(
    10,
    1,
    rustStopCapture({ index: 0 }, RUST_SOURCE_PATH),
    rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH }),
  )

  // Act
  recorder.sink.end(20, {
    kind: 'exited',
    verdict: RUST_PASSED_VERDICT,
    stopsReached: [0],
    stopsNotReached: [],
  })
  recorder.settleEnd({
    kind: 'failed',
    failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
    stopsReached: [0],
    stopsNotReached: [],
  })
  await recorder.seal(undefined, 5_000)
  const history = await repository.rustTestHistories.read(studyId)

  // Assert
  assert.deepEqual(
    history.entries.flatMap((entry) =>
      entry.type === 'end' ? [entry.kind] : [],
    ),
    ['exited'],
  )
  assert.equal(history.status, 'complete')
})

// protects=a failure's code and reason reach the end entry only as words Codebook's Rust modules throw; anything else (another code, a path, a message) is left out; fails_when=an unknown code or a free reason text is stored; no_claim=which failures the run reports
test('the end keeps a known failure code and reason and leaves out unknown words', async (context) => {
  // Arrange
  const known = {
    kind: 'failed' as const,
    failure: { code: 'RUST_TEST_FAILED', reason: 'pause-failed' },
    stopsReached: [0],
    stopsNotReached: [],
  }
  const unknown = {
    kind: 'failed' as const,
    failure: { code: 'RUNTIME_FAILED', reason: 'see /Users/ada/log.txt' },
    stopsReached: [0],
    stopsNotReached: [],
  }

  // Act
  const runs = await Promise.all(
    [known, unknown].map((end) =>
      runRustTestHistory(context, { stops: [{ index: 0 }], end }),
    ),
  )
  const failures = await Promise.all(
    runs.map(async ({ repository, studyId }) => {
      const history = await repository.rustTestHistories.read(studyId)
      const end = history.entries.find((entry) => entry.type === 'end')
      return end?.type === 'end' ? end.failure : undefined
    }),
  )

  // Assert
  assert.deepEqual(failures, [
    { code: 'RUST_TEST_FAILED', reason: 'pause-failed' },
    {},
  ])
})

// protects=the target entry keeps what Cargo resolved and each tool's version number only, leaving out a version line of another shape; fails_when=a whole version line (with its commit and date) is stored, or an unknown shape is stored as a number; no_claim=the probe that read the lines
test('the target entry keeps each tool version as its number and leaves out a version of another shape', async (context) => {
  // Arrange
  const target = {
    ...RUST_TARGET_FACTS,
    toolchain: {
      cargoVersion: 'cargo 1.100.0 (5f3e1a2b4 2026-11-20)',
      rustcVersion: 'rustc 1.101.0-nightly (8c1b2d3e4 2026-11-20)',
      lldbDapVersion: 'lldb-2100.0.17.203',
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, {
    target,
    stops: [{ index: 0 }],
  })
  const history = await repository.rustTestHistories.read(studyId)
  const entry = history.entries.find((candidate) => candidate.type === 'target')

  // Assert
  assert.deepEqual(entry?.type === 'target' && entry.toolchain, {
    cargoVersion: '1.100.0',
    rustcVersion: '1.101.0-nightly',
  })
  assert.equal(entry?.type === 'target' && entry.prettyPrintersLoaded, true)
})

// protects=a file whose folder is named like a token is recorded under one masked path in the header, the source entry, the stop and its snapshot, so the stop stays presentable and the seal complete; fails_when=one of the four holds another spelling, the token is stored, or the seal reads SNAPSHOT_MISSING; no_claim=the replay reopening it in a fresh reader
test('a stop in a folder named like a token is recorded under one masked path everywhere and seals complete', async (context) => {
  // Arrange
  const sourcePath = `crates/${GITHUB_TOKEN}/src/lib.rs`
  const script = {
    sourcePath,
    stops: [{ index: 0 }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const history = await repository.rustTestHistories.read(studyId)
  const source = history.entries.find((entry) => entry.type === 'source')
  const stop = history.entries.find((entry) => entry.type === 'stop')

  // Assert
  assert.equal(history.status, 'complete')
  assert.deepEqual(
    [
      history.header.testFile,
      history.header.declaredStops[0]?.path,
      history.header.sourceHashes[0]?.path,
      source?.type === 'source' && source.path,
      stop?.type === 'stop' && stop.source.path,
      stop?.type === 'stop' && stop.debuggerSnapshot.frames[0]?.source?.name,
    ],
    Array.from({ length: 6 }, () => 'crates/[masked]/src/lib.rs'),
  )
})

// protects=a test that paused ran in a target Cargo resolved, so a journal with a stop and no target entry is partial; fails_when=such a journal seals complete; no_claim=the order rule that a target precedes the stop
test('a stop without a target entry seals partial as TARGET_MISSING', async (context) => {
  // Arrange
  const script = {
    target: null,
    stops: [{ index: 0 }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    ['RUST_TEST_HISTORY_TARGET_MISSING'],
  )
})

// Value: protects=an editor that closes mid-run, or a seal past its bound, leaves a Rust journal with no seal that the repository lists as interrupted, its recorded stop counted and its missing end named; fails_when=the summary of an unsealed Rust history takes its reasons from a seal only, or reads the journal as not interrupted, so no missing end is named; why_new=every other Rust repository test seals its history first, so the summary of an unsealed Rust journal never ran; seam=none; no_claim=a real window's death and another window reading the folder (the writer's abandon stands in for both)
test('a Rust history whose writer is abandoned before its seal lists as interrupted with its recorded stop and the missing end', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)
  const { recorder, studyId } = await startRustTestRecorder(repository, {
    declaredStops: 2,
  })
  recorder.sink.target(0, RUST_TARGET_FACTS)
  recorder.sink.stop(
    10,
    1,
    rustStopCapture({ index: 0 }, RUST_SOURCE_PATH),
    rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH }),
  )
  // The target and the stop are durable before the editor "closes".
  await waitUntil(
    async () =>
      (await repository.rustTestHistories.read(studyId)).entries.some(
        (entry) => entry.type === 'stop',
      ),
    'the target and the stop to be durable',
  )

  // Act
  await recorder.writer.abandon()
  const summary = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.status, 'interrupted')
  assert.equal(summary.reachedStopCount, 1)
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    ['RUST_TEST_HISTORY_END_MISSING', 'RUST_TEST_HISTORY_STOP_NOT_REACHED'],
  )
})

// protects=the journal's order rules: one target, before anything the test did (a source, a stop, an output line, an output cut), and nothing after the end; the writer, the scan and the full read apply this one function; fails_when=a second target, a target after any of those, or an entry after the end is accepted; no_claim=the rules of the shared evidence entries
test('the Rust journal refuses a second target, a target after a source, a stop, an output line or an output cut, and an entry after the end', () => {
  // Arrange
  const header = { declaredStops: [{ path: RUST_SOURCE_PATH, line: 4 }] }
  const target = {
    type: 'target' as const,
    elapsedMs: 5,
    ...RUST_TARGET_FACTS,
    toolchain: {},
  }
  const source = {
    type: 'source' as const,
    elapsedMs: 1,
    path: RUST_SOURCE_PATH,
    hash: SOURCE_HASH,
    text: RUST_SOURCE_TEXT,
  }
  const stop = {
    type: 'stop' as const,
    elapsedMs: 2,
    declaredStopIndex: 0,
    hit: 1,
    generation: 1,
    source: { path: RUST_SOURCE_PATH, hash: SOURCE_HASH, line: 4, column: 9 },
    frame: { name: 'levenshtein::closest_match' },
    facts: {},
    unavailable: [],
    debuggerSnapshot: rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH }),
  }
  const output = {
    type: 'output' as const,
    elapsedMs: 1,
    channel: 'stdout' as const,
    text: 'running 1 test\n',
  }
  const outputCut = {
    type: 'output-truncated' as const,
    elapsedMs: 1,
    limit: 'bytes' as const,
  }
  const end = {
    type: 'end' as const,
    elapsedMs: 2,
    kind: 'stopped' as const,
    stopsReached: [],
    stopsNotReached: [0],
  }
  /** Offers a target to a fresh journal after the given entries (numbered from 1) and returns the journal's refusal, or `accepted`. */
  const refusalOfTargetAfter = (
    entries: RustTestHistoryEntryInput[],
  ): string => {
    const progress = newNodeServerJournalProgress()
    entries.forEach((entry, index) =>
      acceptRustTestEntry(progress, { ...entry, sequence: index + 1 }, header),
    )
    try {
      acceptRustTestEntry(
        progress,
        { ...target, sequence: entries.length + 1 },
        header,
      )
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    return 'accepted'
  }

  // Act
  const refusals = [
    [target],
    [source],
    [source, stop],
    [output],
    [outputCut],
    [end],
  ].map(refusalOfTargetAfter)

  // Assert
  assert.deepEqual(refusals, [
    'Rust test history records its target twice.',
    'Rust test history records its target after the test began.',
    'Rust test history records its target after the test began.',
    'Rust test history records its target after the test began.',
    'Rust test history records its target after the test began.',
    'Rust test history has an entry after its end.',
  ])
})

// protects=the repository keeps Rust histories in their own store, lists them under rustTests and resolves their ids to rust-test only, while the other profiles keep resolving their own; fails_when=a Rust id resolves to another store, is listed elsewhere, or a script id resolves to the Rust store; no_claim=the Library's catalog
test('the repository lists a Rust history under rustTests and resolves its id to rust-test while a script id still resolves to the script store', async (context) => {
  // Arrange
  const { repository, studyId: rustStudyId } = await runRustTestHistory(
    context,
    {
      stops: [{ index: 0 }],
    },
  )
  const { studyId: scriptStudyId } = await runScriptHistory(
    context,
    { declaredStops: 1, hits: [0] },
    repository,
  )

  // Act
  const { rustTests, scripts } = await repository.listByProfile()
  const rustProfile = repository.resolve(rustStudyId)?.profile
  const scriptProfile = repository.resolve(scriptStudyId)?.profile

  // Assert
  assert.deepEqual(
    rustTests.map((summary) => summary.studyId),
    [rustStudyId],
  )
  assert.deepEqual(
    scripts.map((summary) => summary.studyId),
    [scriptStudyId],
  )
  assert.equal(rustProfile, 'rust-test')
  assert.equal(scriptProfile, 'node-script')
})

// protects=a Rust replay's explanation is complete once it cites one hit of every reached stop and the end, and names what it still owes before; fails_when=coverage ignores the end, requires output or the target, or reads complete with a stop uncited; no_claim=the chat's wording
test('learning coverage reads complete once each reached stop and the end are cited', async (context) => {
  // Arrange
  const { repository, studyId } = await runRustTestHistory(context, {
    stops: [{ index: 0 }, { index: 1 }],
    end: {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0, 1],
      stopsNotReached: [],
    },
  })
  // Journal: target 1, source 2, stops 3 and 4, end 5.
  await repository.rustTestHistories.saveLearningMaterial(
    studyId,
    0,
    rustTestMaterialCiting([
      { type: 'stop', sequence: 3, sourceHash: SOURCE_HASH },
    ]),
  )
  const partial = await onlyRustSummary(repository)

  // Act
  await repository.rustTestHistories.saveLearningMaterial(
    studyId,
    1,
    rustTestMaterialCiting([
      { type: 'stop', sequence: 3, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: 4, sourceHash: SOURCE_HASH },
      { type: 'end', sequence: 5 },
    ]),
  )
  const complete = await onlyRustSummary(repository)

  // Assert
  assert.equal(partial.learningCoverage, 'partial')
  assert.deepEqual(partial.learningMissing, [
    { type: 'stop', sequence: 4, declaredStopIndex: 1, hit: 1 },
    { type: 'end', sequence: 5 },
  ])
  assert.equal(complete.learningCoverage, 'complete')
  assert.equal(complete.title, 'Finding the closest match')
})

// protects=the codebook://node-history resource of a Rust history lists what a step may cite (outputs, stops, the end) and leaves out the target and the stored source, serves a stop's whole snapshot with its executed source, and states the verdicts under the rust-test profile; fails_when=a storage-only entry is listed, a stop's detail lacks its source text, or the verdicts name another profile; no_claim=the routing in resources.ts
test('the Rust history resource lists outputs, stops and the end, serves a stop with its source, and states its verdicts as rust-test', async (context) => {
  // Arrange
  const { repository, studyId } = await runRustTestHistory(context, {
    output: ['running 1 test\n'],
    stops: [{ index: 0 }],
    end: {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  })
  const store = repository.rustTestHistories

  // Act
  const events = readPageContent(
    await readRustTestHistoryResource(store, studyId, 'events'),
  )
  // Journal: target 1, output 2, source 3, stop 4, end 5.
  const stop = readPageContent(
    await readRustTestHistoryResource(store, studyId, 'events/4'),
  )
  const stopState = readPageContent(
    await readRustTestHistoryResource(
      store,
      studyId,
      'events/4/debugger-snapshot',
    ),
  )
  const history = readPageContent(
    await readRustTestHistoryResource(store, studyId, undefined),
  )

  // Assert
  assert.deepEqual(
    events.map((event: { sequence: number; type: string }) => [
      event.sequence,
      event.type,
    ]),
    [
      [2, 'output'],
      [4, 'stop'],
      [5, 'end'],
    ],
  )
  assert.equal('debuggerSnapshot' in stop, false)
  assert.equal(
    stop.debuggerSnapshotUri,
    `codebook://node-history/${studyId}/events/4/debugger-snapshot`,
  )
  assert.equal(
    stopState.debuggerSnapshot.frames[0].source.text,
    RUST_SOURCE_TEXT,
  )
  assert.equal(history.profile, 'rust-test')
  assert.equal(history.saved, true)
  assert.equal(history.captureComplete, true)
})

// protects=the header written before the run hides and masks the question, names the test file and every declared stop by one recorded path in declared order, keeps the declared package, and lists each source hash once; fails_when=the question keeps a root or a token, a stop is out of order, or the test file's hash is listed twice; no_claim=the store's stamping of formatVersion
test('the Rust header masks the question, records the declared stops in order and lists each source hash once', () => {
  // Arrange
  const input = {
    workspaceKey: 'a'.repeat(64),
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.parse('2026-12-13T00:00:00.000Z'),
    question: `Why does /Users/ada/work keep ${GITHUB_TOKEN}?`,
    configuration: rustTestConfiguration(2, RUST_SOURCE_PATH),
    configurationHash: 'b'.repeat(64),
    repositoryRevision: { revision: 'f0453e69', dirty: false },
    hideRoots: (text: string): string => text.replaceAll('/Users/ada', '~'),
  }

  // Act
  const header = buildRustTestHistoryHeader(input)

  // Assert
  assert.equal(header.question, 'Why does ~/work keep [masked]?')
  assert.equal(header.studyId, `${input.instanceId}_${input.runId}`)
  assert.equal(header.declaredPackage, 'fallow-types')
  assert.equal('declaredTarget' in header, false)
  assert.equal(header.testName, 'tests::closest_match_finds_typo')
  assert.deepEqual(header.declaredStops, [
    { path: 'src/levenshtein.rs', line: 4 },
    { path: 'src/levenshtein.rs', line: 6 },
  ])
  assert.deepEqual(header.sourceHashes, [
    { path: 'src/levenshtein.rs', hash: SOURCE_HASH },
  ])
})

// protects=a tool version the target entry cannot store is left out, so the journal's first entry is still written and the run's stop, output and end survive the seal; fails_when=an over-long version is stored, or it fails the target entry and the seal deletes the whole history; no_claim=the probe that read the version lines
test('a tool version longer than the target entry stores is left out and the run keeps its target, output, stop and end', async (context) => {
  // Arrange
  const target = {
    ...RUST_TARGET_FACTS,
    toolchain: {
      // 64 characters, the bound: kept.
      cargoVersion: `cargo 1.100.0-${'a'.repeat(56)} (5f3e1a2b4 2026-11-20)`,
      // 65 characters: left out.
      rustcVersion: `rustc 1.101.0-${'b'.repeat(57)} (8c1b2d3e4 2026-11-20)`,
    },
  }
  const script = {
    target,
    output: ['running 1 test\n'],
    stops: [{ index: 0 }],
    end: {
      kind: 'exited' as const,
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const history = await repository.rustTestHistories.read(studyId)
  const entry = history.entries.find((candidate) => candidate.type === 'target')

  // Assert
  assert.equal(history.status, 'complete')
  assert.deepEqual(
    history.entries.map((candidate) => candidate.type),
    ['target', 'output', 'source', 'stop', 'end'],
  )
  assert.deepEqual(entry?.type === 'target' && entry.toolchain, {
    cargoVersion: `1.100.0-${'a'.repeat(56)}`,
  })
})

// protects=a libtest count beyond the safe integers (only a test printing libtest lines of its own produces one) keeps the exited end with its unverified verdict and reason, stores no number for that count, and the replay's end region names no count; fails_when=the count fails the end entry so the journal loses its end and the seal reads APPEND_FAILED, a clamped or invented number is stored, or the region words a count; no_claim=the parser's rules
test('a libtest count beyond the safe integers keeps the unverified end with its reason, stores no number for it, and the replay names no count', async (context) => {
  // Arrange
  const verdict = parseRustTestOutput({
    stdoutLines: [
      'running 99999999999999999999 tests',
      `test ${RUST_TEST_NAME} ... ok`,
      'test result: ok. 99999999999999999999 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out',
    ],
    testName: RUST_TEST_NAME,
    exitCode: 0,
    truncated: false,
  })
  const script = {
    stops: [{ index: 0 }],
    end: {
      kind: 'exited' as const,
      verdict,
      stopsReached: [0],
      stopsNotReached: [],
    },
  }

  // Act
  const { repository, studyId } = await runRustTestHistory(context, script)
  const summary = await onlyRustSummary(repository)
  const history = await repository.rustTestHistories.read(studyId)
  const end = history.entries.find((entry) => entry.type === 'end')

  // Assert
  assert.deepEqual(
    summary.captureMissing.map((reason) => reason.code),
    ['RUST_TEST_HISTORY_VERDICT_UNVERIFIED'],
  )
  assert.deepEqual(end?.type === 'end' && end.verdict, {
    outcome: 'unverified',
    exitCode: 0,
    passed: null,
    failed: 0,
    ignored: 0,
    ranCount: null,
    reason:
      'Expected libtest to report exactly 1 test for "tests::closest_match_finds_typo" (observed 100000000000000000000).',
  })
  assert.deepEqual(end?.type === 'end' && describeRustTestEndRegion(end), {
    state: 'Result unverified · exit code 0',
    note: 'Expected libtest to report exactly 1 test for "tests::closest_match_finds_typo" (observed 100000000000000000000).',
  })
})

// protects=the header written before Cargo plans hides the private folders a declared test name names, so header.json never holds one while the build runs or after a window dies; fails_when=the test name is stored with a private root; no_claim=which roots a window hides
test('a declared test name that names a private folder reaches header.json hidden', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const header = buildRustTestHistoryHeader({
    workspaceKey: repository.rustTestHistories.workspaceKey,
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.parse('2026-12-13T00:00:00.000Z'),
    configuration: {
      ...rustTestConfiguration(1, RUST_SOURCE_PATH),
      testName: '/Users/ada/work/tests::closest_match_finds_typo',
    },
    configurationHash: 'b'.repeat(64),
    repositoryRevision: { revision: 'f0453e69', dirty: false },
    hideRoots: (text: string): string => text.replaceAll('/Users/ada', '~'),
  })

  // Act
  const writer = await repository.rustTestHistories.start(header)
  const stored = await readFile(
    join(
      learningDirectory,
      RUST_TEST_HISTORY_DIRECTORY,
      header.studyId,
      'header.json',
    ),
    'utf8',
  )
  // The history holds nothing to replay, so its seal removes the folder the header was read from.
  await writer.seal()

  // Assert
  assert.equal(
    JSON.parse(stored).testName,
    '~/work/tests::closest_match_finds_typo',
  )
  assert.doesNotMatch(stored, /\/Users\/ada/)
})

// protects=a declared test name that hiding makes longer (a root's words replacing a shorter root) is cut to the header's bound, so the history still starts; fails_when=the hidden name passes the bound and the store refuses the header, leaving the run without a history; no_claim=which roots a window hides
test('a declared test name that hiding lengthens is cut to the header bound and the history still starts', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const header = buildRustTestHistoryHeader({
    workspaceKey: repository.rustTestHistories.workspaceKey,
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.parse('2026-12-13T00:00:00.000Z'),
    configuration: {
      ...rustTestConfiguration(1, RUST_SOURCE_PATH),
      // 240 characters, the bound; each 2-character root becomes the 11 characters `<workspace>`.
      testName: '/w'.repeat(120),
    },
    configurationHash: 'b'.repeat(64),
    repositoryRevision: { revision: 'f0453e69', dirty: false },
    hideRoots: (text: string): string => text.replaceAll('/w', '<workspace>'),
  })

  // Act
  const writer = await repository.rustTestHistories.start(header)
  const stored = await readFile(
    join(
      learningDirectory,
      RUST_TEST_HISTORY_DIRECTORY,
      header.studyId,
      'header.json',
    ),
    'utf8',
  )
  // The history holds nothing to replay, so its seal removes the folder the header was read from.
  await writer.seal()

  // Assert
  assert.equal(
    JSON.parse(stored).testName,
    `${'<workspace>'.repeat(21)}<workspac`,
  )
})

/**
 * Writes a Rust history whose target and first output line are durable, makes its next journal write fail with `error` the way the disk refuses one, seals it, and returns its `sealed.json` as it is on disk.
 * @param context - The test whose end removes the learning directory.
 * @param error - What opening the journal throws.
 * @returns The raw text of `sealed.json`.
 */
async function sealedAfterFailedWrite(
  context: TestContext,
  error: Error,
): Promise<string> {
  const { repository, learningDirectory } = await openServerRepository(context)
  const header = buildRustTestHistoryHeader({
    workspaceKey: repository.rustTestHistories.workspaceKey,
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.parse('2026-12-13T00:00:00.000Z'),
    configuration: rustTestConfiguration(1, RUST_SOURCE_PATH),
    configurationHash: 'b'.repeat(64),
    repositoryRevision: { revision: 'f0453e69', dirty: false },
    hideRoots: (text: string): string => text,
  })
  const writer = await repository.rustTestHistories.start(header)
  await writer.appendTarget({
    elapsedMs: 0,
    packageName: 'fallow-types',
    target: { kind: 'lib', name: 'fallow_types' },
    toolchain: { cargoVersion: '1.100.0' },
    prettyPrintersLoaded: true,
  })
  await writer.appendEntry({
    type: 'output',
    elapsedMs: 10,
    channel: 'stdout',
    text: 'running 1 test\n',
  })
  const openBefore = fsPromises.open
  let failJournal = true
  context.mock.method(
    fsPromises,
    'open',
    async (...input: Parameters<typeof openBefore>) => {
      if (failJournal && String(input[0]).endsWith('events.jsonl')) throw error
      return openBefore(...input)
    },
  )
  await writer
    .appendEntry({
      type: 'output',
      elapsedMs: 20,
      channel: 'stdout',
      text: `test ${RUST_TEST_NAME} ... ok\n`,
    })
    .catch(() => undefined)
  failJournal = false
  await writer.seal()
  context.mock.restoreAll()
  return (await readHistoryFiles(learningDirectory, header.studyId)).sealed
}

/** Reads the append-failure reason out of the raw text of a Rust history's `sealed.json`. */
function appendFailureOf(sealed: string): unknown {
  return JSON.parse(sealed).reasons.find(
    (reason: { code: string }) =>
      reason.code === 'RUST_TEST_HISTORY_APPEND_FAILED',
  )
}

// protects=a journal write the disk refuses seals the history partial with the append-failure reason naming the system error's code only, so the error's message, which names a private path, never reaches sealed.json; fails_when=the message or any part of it is stored, or the code is lost; no_claim=which disk errors occur
test('a Rust history whose journal write failed with a disk error seals partial naming the error code and no word of its message', async (context) => {
  // Arrange
  const diskFull = Object.assign(
    new Error(
      "ENOSPC: no space left on device, open '/Users/ada/work/.codebook/events.jsonl'",
    ),
    { code: 'ENOSPC' },
  )

  // Act
  const sealed = await sealedAfterFailedWrite(context, diskFull)

  // Assert
  assert.equal(JSON.parse(sealed).status, 'partial')
  assert.deepEqual(appendFailureOf(sealed), {
    code: 'RUST_TEST_HISTORY_APPEND_FAILED',
    params: { lastEntry: 'output (entry 2)', cause: 'ENOSPC' },
    text: 'The history could not be written after output (entry 2): ENOSPC.',
  })
  assert.doesNotMatch(sealed, /\/Users\/ada|no space left|device/)
})

// protects=a failed journal write whose error carries no code, or a code of another shape than a system error's (one that could carry a path), seals partial with fixed words instead of anything the error carries; fails_when=the message or the crafted code reaches sealed.json; no_claim=which errors occur
test('a Rust history whose journal write failed without a system error code seals partial with fixed words', async (context) => {
  // Arrange
  const withoutCode = new Error('write failed under /Users/ada/work')
  const otherShape = Object.assign(new Error('write failed'), {
    code: 'ENOSPC at /Users/ada/work',
  })

  // Act
  const sealedTexts = [
    await sealedAfterFailedWrite(context, withoutCode),
    await sealedAfterFailedWrite(context, otherShape),
  ]

  // Assert
  assert.deepEqual(sealedTexts.map(appendFailureOf), [
    {
      code: 'RUST_TEST_HISTORY_APPEND_FAILED',
      params: { lastEntry: 'output (entry 2)', cause: 'the write was refused' },
      text: 'The history could not be written after output (entry 2): the write was refused.',
    },
    {
      code: 'RUST_TEST_HISTORY_APPEND_FAILED',
      params: { lastEntry: 'output (entry 2)', cause: 'the write was refused' },
      text: 'The history could not be written after output (entry 2): the write was refused.',
    },
  ])
  assert.deepEqual(
    sealedTexts.map((sealed) => /\/Users\/ada|write failed/.test(sealed)),
    [false, false],
  )
})
