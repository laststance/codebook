import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import type { RustTestHistorySink } from '../rustTestHistorySink'

import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
} from './utils/rustWorkspaceFixture'

/** The libtest output of the fixture's test passing. */
const PASSING_OUTPUT = `running 1 test\r\ntest ${RUST_TEST_NAME} ... ok\r\n\r\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s\r\n\r\n`

/** Text shaped like a GitHub token, built so no literal credential sits in this file. */
const GITHUB_SHAPED_TEXT = `ghp_${'x'.repeat(36)}`

/** A stop snapshot as the debugger builds one while a history records the run. */
const SNAPSHOT: ReplayDebugSnapshot = {
  version: 1,
  frames: [
    {
      name: 'closest_match_finds_typo',
      line: 18,
      column: 9,
      scopes: [{ name: 'Locals', variables: [0] }],
    },
  ],
  variables: [{ name: 'typo', value: '"lenght"', type: '&str', children: [] }],
  limitations: [],
}

/** One report the run made to its history, with what the terminal had been told when it came. */
type HistoryReport = {
  kind: 'output' | 'target' | 'stop' | 'end'
  elapsedMs: number
  detail: unknown
  /** How many writes the terminal had received when the report came. */
  terminalWrites: number
  /** Whether the debugger had been asked to launch when the report came. */
  launched: boolean
}

/** A history that records every report the run makes, and what the terminal and the debugger had seen by then; its `observe` readers are set once the harness exists. */
function recordingHistory() {
  const reports: HistoryReport[] = []
  const observe = { terminalWrites: () => 0, launched: () => false }
  const report = (
    kind: HistoryReport['kind'],
    elapsedMs: number,
    detail: unknown,
  ): void => {
    reports.push({
      kind,
      elapsedMs,
      detail,
      terminalWrites: observe.terminalWrites(),
      launched: observe.launched(),
    })
  }
  const sink: RustTestHistorySink = {
    output: (elapsedMs, channel, text) =>
      report('output', elapsedMs, { channel, text }),
    target: (elapsedMs, facts) => report('target', elapsedMs, facts),
    stop: (elapsedMs, generation, capture, snapshot) =>
      report('stop', elapsedMs, { generation, capture, snapshot }),
    end: (elapsedMs, end) => report('end', elapsedMs, end),
    flush: () => undefined,
  }
  return { sink, reports, observe }
}

/** A history whose every report throws. */
const THROWING_HISTORY: RustTestHistorySink = {
  output: () => {
    throw new Error('the history refused the output')
  },
  target: () => {
    throw new Error('the history refused the target')
  },
  stop: () => {
    throw new Error('the history refused the stop')
  },
  end: () => {
    throw new Error('the history refused the end')
  },
  flush: () => {
    throw new Error('the history refused the flush')
  },
}

/** A run over the fixture workspace with a recording history, the history's observers wired to the run's terminal and debugger. */
async function recordedRun(context: Parameters<typeof createRustWorkspace>[0]) {
  const workspace = await createRustWorkspace(context)
  const history = recordingHistory()
  const harness = rustTestRunHarness(workspace, { history: history.sink })
  history.observe.terminalWrites = () =>
    harness.terminals[0]?.written.length ?? 0
  history.observe.launched = () => harness.debug.input !== undefined
  return { harness, reports: history.reports }
}

// protects=each output line reaches the history as the chat's tail judges it (masked whole, color codes left out, a line with a secret touching a color code as one mask, a too-long line as its marker), with a line break, at rising launch-relative times, and before the terminal is told the text that completed it (Issue 443 Task 4, design 9 amendment 1 and 10.2); fails_when=the history gets the raw stream, a part of a secret, the chat's escaping, times not measured from the launch, or the line after the terminal; no_claim=the history's own coalescing (slice A)
test('output lines reach the history judged, at rising launch times, before the terminal shows them', async (context) => {
  // Arrange
  const { harness, reports } = await recordedRun(context)
  await harness.run.prepare()

  // Act
  harness.clock.advance(40)
  harness.debug.output('running 1 test\r\n')
  harness.clock.advance(25)
  harness.debug.output('test a ... \u001b[32mok\u001b[0m\r\n')
  harness.clock.advance(10)
  harness.debug.output(`token \u001b[32m${GITHUB_SHAPED_TEXT}\u001b[0m\r\n`)
  harness.clock.advance(5)
  harness.debug.output(`${'y'.repeat(5_000)}\n`, 'stderr')

  // Assert
  assert.deepEqual(
    reports
      .filter((report) => report.kind === 'output')
      .map(({ elapsedMs, detail, terminalWrites }) => ({
        elapsedMs,
        detail,
        terminalWrites,
      })),
    [
      {
        elapsedMs: 40,
        detail: { channel: 'stdout', text: 'running 1 test\n' },
        terminalWrites: 0,
      },
      {
        elapsedMs: 65,
        detail: { channel: 'stdout', text: 'test a ... ok\n' },
        terminalWrites: 1,
      },
      {
        elapsedMs: 75,
        detail: { channel: 'stdout', text: '[masked]\n' },
        terminalWrites: 2,
      },
      {
        elapsedMs: 80,
        detail: {
          channel: 'stderr',
          text: '[line not shown: longer than 4,096 characters]\n',
        },
        terminalWrites: 3,
      },
    ],
  )
})

// protects=the history learns once, before the test is launched and at time 0, what Cargo resolved, the three probed tool versions and whether the formatters loaded (design 3 "The run"); fails_when=the target is reported after the launch, twice, or without the versions or the formatter state; no_claim=how the history keeps only version numbers (slice A's sink)
test('the target is reported once before the launch with the toolchain and the formatters', async (context) => {
  // Arrange
  const { harness, reports } = await recordedRun(context)

  // Act
  await harness.run.prepare()

  // Assert
  assert.deepEqual(
    reports.map(({ kind, elapsedMs, detail, launched }) => ({
      kind,
      elapsedMs,
      detail,
      launched,
    })),
    [
      {
        kind: 'target',
        elapsedMs: 0,
        detail: {
          packageName: 'fallow-types',
          target: { kind: 'lib', name: 'fallow_types' },
          toolchain: {
            cargoVersion: 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
            rustcVersion: 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
            lldbDapVersion: 'lldb-dap version 21.0.0',
          },
          prettyPrintersLoaded: true,
        },
        launched: false,
      },
    ],
  )
})

// protects=a declared stop reaches the history with its launch-relative time, its pause generation, the capture and the snapshot as the history's own parameter, while the run's view keeps the capture without the snapshot (design 3 "The run"); fails_when=the snapshot is lost, reaches the view, or the generation is not the pause's; no_claim=how the history stores the stop (slice A)
test('a stop reaches the history with its snapshot and the view keeps the capture without it', async (context) => {
  // Arrange
  const { harness, reports } = await recordedRun(context)
  await harness.run.prepare()
  harness.clock.advance(120)

  // Act
  harness.debug.hit(0, SNAPSHOT)

  // Assert
  const stops = reports.filter((report) => report.kind === 'stop')
  assert.equal(stops.length, 1)
  const detail = stops[0]?.detail as {
    generation: number
    capture: Record<string, unknown>
    snapshot: ReplayDebugSnapshot
  }
  assert.equal(stops[0]?.elapsedMs, 120)
  assert.equal(detail.generation, 1)
  assert.equal(detail.capture.stopIndex, 0)
  assert.equal('replaySnapshot' in detail.capture, false)
  assert.deepEqual(detail.snapshot, SNAPSHOT)
  const captures = harness.run.view().captures
  assert.equal(captures.length, 1)
  assert.equal('replaySnapshot' in (captures[0] ?? {}), false)
})

// protects=a test that exits reports one end with libtest's verdict and the stops reached and not reached, after the last output line (design 3 "The run": handleEnded); fails_when=no end, a wrong verdict or stop list, or output after the end; no_claim=the verdict parser (its own tests)
test('an exit reports the verdict and the stop lists after the last output line', async (context) => {
  // Arrange
  const { harness, reports } = await recordedRun(context)
  await harness.run.prepare()
  const pause = harness.debug.hit(0, SNAPSHOT)
  await harness.run.continue(pause)

  // Act
  harness.clock.advance(300)
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)

  // Assert
  assert.deepEqual(
    reports.map((report) => report.kind),
    ['target', 'stop', 'output', 'output', 'output', 'output', 'output', 'end'],
  )
  assert.deepEqual(reports.at(-1), {
    kind: 'end',
    elapsedMs: 300,
    detail: {
      kind: 'exited',
      verdict: {
        outcome: 'passed',
        exitCode: 0,
        passed: 1,
        failed: 0,
        ignored: 0,
        ranCount: 1,
      },
      stopsReached: [0],
      stopsNotReached: [1],
    },
    terminalWrites: 1,
    launched: true,
  })
})

// protects=the run's own failure reports one end with the error's code and reason word only, never its message (which can name private paths), and the stops not reached (design 3 "The run": handleFailure, 10.4); fails_when=no end, a message reaches the history, or the reason is dropped; no_claim=which codes the history keeps (slice A)
test('a failure reports its code and reason word and no message', async (context) => {
  // Arrange
  const { harness, reports } = await recordedRun(context)
  await harness.run.prepare()

  // Act
  harness.debug.input?.onFailed(
    new StudyError(
      'RUST_TEST_FAILED',
      'The debugger ended in /Users/learner/private before the test reported its exit.',
      undefined,
      undefined,
      undefined,
      { reason: 'debugger-exited' },
    ),
  )

  // Assert
  const ends = reports.filter((report) => report.kind === 'end')
  assert.deepEqual(
    ends.map((end) => end.detail),
    [
      {
        kind: 'failed',
        failure: { code: 'RUST_TEST_FAILED', reason: 'debugger-exited' },
        stopsReached: [],
        stopsNotReached: [0, 1],
      },
    ],
  )
  assert.equal(JSON.stringify(reports).includes('/Users/learner'), false)
})

// protects=a run stopped before the test ended reports no end (the history derives `stopped` itself), and the line the stop cut off reaches the history as the tail's marker line (design 3 "A stop reports no end", design 10.2); fails_when=a stop reports an end, or the cut line is lost or shown in part; no_claim=the derived end (slice A's writer)
test('a stop reports no end and the cut line reaches the history as its marker', async (context) => {
  // Arrange
  const { harness, reports } = await recordedRun(context)
  await harness.run.prepare()
  harness.debug.output('half of a line ')

  // Act
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    reports.map((report) => report.kind),
    ['target', 'output'],
  )
  assert.deepEqual(reports[1]?.detail, {
    channel: 'stdout',
    text: '[line not shown: unfinished when the run ended]\n',
  })
})

// protects=a history whose every report throws changes nothing in the run: it moves through its states, reaches both stops and ends with a passed verdict as a run without a history does (design 3: every sink call is guarded and never awaited); fails_when=a throwing report reaches the run's state machine, the debugger or the verdict; no_claim=how the history marks itself failed (slice A)
test('a throwing history changes nothing in the run', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, { history: THROWING_HISTORY })
  await harness.run.prepare()

  // Act
  const first = harness.debug.hit(0, SNAPSHOT)
  await harness.run.continue(first)
  const second = harness.debug.hit(1)
  await harness.run.continue(second)
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)

  // Assert
  assert.deepEqual(harness.states, [
    'building',
    'running',
    'paused',
    'running',
    'paused',
    'running',
    'ended',
  ])
  const view = harness.run.view()
  assert.deepEqual(view.stopsReached, [0, 1])
  assert.equal(view.captures.length, 2)
  assert.equal(view.verdict?.outcome, 'passed')
})

// protects=the debugger keeps each stop's reads for a snapshot only when a history records the run, so a live-only run's requests stay Part 1's (design 3 launchInput); fails_when=a run without a history asks the debugger to keep reads, or one with a history does not; no_claim=the debugger's requests (rustLaunchAndPause5)
test('the debugger keeps stop reads for a snapshot only when a history records the run', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const recorded = rustTestRunHarness(workspace, {
    history: recordingHistory().sink,
  })
  const live = rustTestRunHarness(workspace)

  // Act
  await recorded.run.prepare()
  await live.run.prepare()

  // Assert
  assert.deepEqual(
    [recorded.debug.input?.capturesReplay, live.debug.input?.capturesReplay],
    [true, false],
  )
})
