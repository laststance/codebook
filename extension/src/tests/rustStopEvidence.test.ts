import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import type { ExpectedLldbLaunch } from '../lldbDebugAdapter'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestView } from '../rustTestRuntimeTypes'
import {
  childrenInListing,
  findRemainingRustProcesses,
  mergeAdapterTrees,
  type NamedRustTestProcess,
  recordAdapterTree,
  type RecordedRustProcess,
  type RustProcessProbe,
  type RustSessionEvidence,
} from '../utils/findRemainingRustProcesses'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import { projectRustTestState } from '../utils/projectRustTestState'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

/** The test binary the debugger launches. */
const TEST_BINARY = '/repo/target/debug/deps/fallow_types-1a2b3c'
/** The test's start while the debugger held it. */
const TEST_START = 'Sat Dec 12 18:42:20 2026'
/** The debug helper's start while `lldb-dap` held it. */
const HELPER_START = 'Sat Dec 12 18:42:19 2026'
/** The pid the fake editor's first `lldb-dap` gets. */
const LLDB_DAP_PID = 4100
/** The debug helper `lldb-dap` started, with its start. */
const HELPER: RecordedRustProcess = {
  pid: 4101,
  start: HELPER_START,
  program: 'debugserver',
}
/** The notice of a test binary the debugger never named before it ended. */
const TEST_BINARY_NOTICE = `the test binary fallow_types-1a2b3c may still be running: the debugger ended before it named the test's process, so Codebook cannot check it (look for a process running ${TEST_BINARY})`
/** The notice of a debug helper no listing saw while `lldb-dap` lived. */
const HELPER_NOTICE =
  "the debugger's helper process may still be running: it could not be listed while the debugger ran, so Codebook cannot check whether it ended"

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/**
 * A read-only probe over a table of running processes and their starts; a start of `undefined` cannot be read.
 * @param running - The running processes by id, with their starts.
 * @param children - The children of each listed parent; a parent without an entry is in no listing unless it runs.
 */
function tableProbe(
  running: Record<number, string | undefined>,
  children: Record<number, Array<{ pid: number; program: string }>> = {},
): RustProcessProbe {
  return {
    isProcessGone: (pid) => !Object.hasOwn(running, pid),
    readStart: async (pid) => running[pid],
    listChildren: async (parentPid) => {
      if (Object.hasOwn(children, parentPid)) return children[parentPid]
      return Object.hasOwn(running, parentPid) ? [] : undefined
    },
  }
}

/** The evidence of a launched session after `lldb-dap` is gone, its test never named and no listing having seen anything, plus the test's overrides. */
function goneAdapterEvidence(
  overrides: Partial<RustSessionEvidence> = {},
): RustSessionEvidence {
  return {
    launch: 'sent',
    exitedSeen: false,
    adapterTree: { helpers: [], targets: [], coversLaunch: true },
    canStillRecord: false,
    testBinary: TEST_BINARY,
    ...overrides,
  }
}

/** Judges the evidence with a deadline far enough away. */
function judgementOf(evidence: RustSessionEvidence, probe: RustProcessProbe) {
  return findRemainingRustProcesses(evidence, probe, Date.now() + 5_000)
}

// protects=a launch lldb-dap refused created no test process, so nothing of the test is waited for; fails_when=a refused launch reads as a test that may still run; no_claim=which launches lldb-dap refuses
test('a refused launch leaves no test process to wait for', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({ launch: 'refused' })

  // Act
  const judged = await judgementOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [] })
})

// protects=the BUSY-forever defect: a launched test no process event named, after lldb-dap is gone, can never be checked, so it is reported as unconfirmable by its binary's name and path instead of as remaining on every stop; fails_when=it reads remaining after lldb-dap is gone; no_claim=whether the test still runs
test('a test never named after the debugger is gone is reported unconfirmable by its binary path', async () => {
  // Arrange
  const evidence = goneAdapterEvidence()

  // Act
  const judged = await judgementOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(judged, {
    remaining: [],
    unconfirmable: [TEST_BINARY_NOTICE],
  })
})

// protects=a test process a listing found under the helper while lldb-dap lived is judged by its identity even after a refused launch, since the refusal may come after the process started (Codex sketch P1); fails_when=refused or not-named skips a recorded target; no_claim=when lldb-dap refuses
test('a test process a listing found is judged by its identity even after a refused launch', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({
    launch: 'refused',
    adapterTree: {
      helpers: [],
      targets: [
        { pid: 4242, start: TEST_START, program: 'fallow_types-1a2b3c' },
      ],
      coversLaunch: true,
    },
  })

  // Act
  const judged = await judgementOf(evidence, tableProbe({ 4242: TEST_START }))

  // Assert
  assert.deepEqual(judged, {
    remaining: ['fallow_types-1a2b3c (pid 4242) is still running'],
    unconfirmable: [],
  })
})

// protects=a test process a listing found and that later ended (its id now another process's) counts as ended, so the stop confirms without a process event; fails_when=a listed target is not judged by its start; no_claim=the start reader's precision
test('a test process a listing found counts as ended once its id names another process', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({
    adapterTree: {
      helpers: [],
      targets: [
        { pid: 4242, start: TEST_START, program: 'fallow_types-1a2b3c' },
      ],
      coversLaunch: true,
    },
  })

  // Act
  const judged = await judgementOf(
    evidence,
    tableProbe({ 4242: 'Sat Dec 12 19:03:44 2026' }),
  )

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [] })
})

// protects=a named test whose start read failed takes the start a listing confirmed for the same id, so it is still judged by identity; fails_when=the listed start is ignored and the test reads unconfirmable; no_claim=why the first read failed
test('a named test whose start read failed is judged by the start a listing confirmed', async () => {
  // Arrange
  const named: NamedRustTestProcess = {
    pid: 4242,
    program: 'fallow_types-1a2b3c',
    start: Promise.resolve(undefined),
  }
  const evidence = goneAdapterEvidence({
    testProcess: named,
    adapterTree: {
      helpers: [],
      targets: [
        { pid: 4242, start: TEST_START, program: 'fallow_types-1a2b3c' },
      ],
      coversLaunch: true,
    },
  })

  // Act
  const judged = await judgementOf(evidence, tableProbe({ 4242: TEST_START }))

  // Assert
  assert.deepEqual(judged, {
    remaining: ['fallow_types-1a2b3c (pid 4242) is still running'],
    unconfirmable: [],
  })
})

// protects=a named test whose start was never confirmed and whose id is taken reads remaining while lldb-dap may still let a listing confirm it, and unconfirmable (no pid, no kill instruction) once nothing can; fails_when=it holds the run forever or names a pid a stranger may hold; no_claim=who holds the id
test('a named test with no confirmed start is remaining while the debugger may live and unconfirmable after', async () => {
  // Arrange
  const named: NamedRustTestProcess = {
    pid: 4242,
    program: 'fallow_types-1a2b3c',
    start: Promise.resolve(undefined),
  }
  const probe = tableProbe({ 4242: 'Sat Dec 12 19:03:44 2026' })

  // Act
  const whileLive = await judgementOf(
    goneAdapterEvidence({ testProcess: named, canStillRecord: true }),
    probe,
  )
  const afterGone = await judgementOf(
    goneAdapterEvidence({ testProcess: named }),
    probe,
  )

  // Assert
  assert.deepEqual(whileLive, {
    remaining: ['fallow_types-1a2b3c (pid 4242) may still be running'],
    unconfirmable: [],
  })
  assert.deepEqual(afterGone, {
    remaining: [],
    unconfirmable: [
      'fallow_types-1a2b3c may still be running: Codebook could not confirm which process it was while the debugger ran, so it cannot check whether it ended',
    ],
  })
})

// protects=a named test whose id is gone counts as ended at once, without waiting for a start read still under way (Codex sketch P1); fails_when=a gone id waits for its start; no_claim=the read's duration
test('a named test whose id is gone ends without waiting for its start', async () => {
  // Arrange
  const named: NamedRustTestProcess = {
    pid: 4242,
    program: 'fallow_types-1a2b3c',
    start: new Promise<string | undefined>(() => undefined),
  }

  // Act
  const judged = await judgementOf(
    goneAdapterEvidence({ testProcess: named }),
    tableProbe({}),
  )

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [] })
})

// protects=the BUSY-forever defect for the helper: no listing saw lldb-dap's children while it lived and lldb-dap is gone, so the helper is reported unconfirmable, never remaining on every stop; fails_when=a never-listed helper holds the run; no_claim=whether a helper ran
test('a helper no listing saw before the debugger was gone is reported unconfirmable', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({
    exitedSeen: true,
    adapterTree: undefined,
  })

  // Act
  const judged = await judgementOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [HELPER_NOTICE] })
})

// protects=a listing that saw lldb-dap only before it answered the launch does not show that no helper ran, so a missing helper still reads unconfirmable after lldb-dap is gone (Codex sketch P1); fails_when=an early empty listing confirms the helper's absence; no_claim=when lldb-dap starts its helper
test('an empty listing taken before the launch was answered does not prove that no helper ran', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({
    exitedSeen: true,
    adapterTree: { helpers: [], targets: [], coversLaunch: false },
  })

  // Act
  const judged = await judgementOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [HELPER_NOTICE] })
})

// protects=no launch reached lldb-dap, so no helper was started for it; fails_when=an unlaunched session reads a helper that may still run; no_claim=helpers lldb-dap starts on its own
test('a session whose launch never reached the debugger has no helper to wait for', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({
    launch: 'not-sent',
    adapterTree: undefined,
  })

  // Act
  const judged = await judgementOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [] })
})

// protects=a helper seen by a listing whose start could not be confirmed is gone once its id is; fails_when=an unconfirmed helper with a gone id reads as remaining; no_claim=reaping
test('an unconfirmed helper whose id is gone counts as ended', async () => {
  // Arrange
  const evidence = goneAdapterEvidence({
    exitedSeen: true,
    adapterTree: {
      helpers: [{ pid: 4101, start: undefined, program: 'debugserver' }],
      targets: [],
      coversLaunch: true,
    },
  })

  // Act
  const judged = await judgementOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(judged, { remaining: [], unconfirmable: [] })
})

// protects=one listing records lldb-dap's helper and the helper's child that runs the test binary, each with its start, and leaves out another child of the helper (Codex sketch P1: only the test binary is the test); fails_when=the target is missed or an unrelated child is taken for the test; no_claim=the real ps listing
test('a listing records the helper and only its child that runs the test binary', async () => {
  // Arrange
  const probe = tableProbe(
    { 4101: HELPER_START, 4242: TEST_START, 4243: TEST_START },
    {
      [LLDB_DAP_PID]: [{ pid: 4101, program: 'debugserver' }],
      4101: [
        { pid: 4242, program: 'fallow_types-1a2b3c' },
        { pid: 4243, program: 'sh' },
      ],
    },
  )

  // Act
  const tree = await recordAdapterTree(
    LLDB_DAP_PID,
    'fallow_types-1a2b3c',
    probe,
  )

  // Assert
  assert.deepEqual(tree, {
    helpers: [HELPER],
    targets: [{ pid: 4242, program: 'fallow_types-1a2b3c', start: TEST_START }],
  })
})

// protects=a listing that does not show lldb-dap itself records nothing, so a listing taken after lldb-dap died (its helper handed to another parent) never reads as "no helper" (codex-structured-p1 P1-3); fails_when=an absent parent's empty child list is recorded; no_claim=how fast the system hands orphans over
test('a listing that does not show the debugger records nothing', async () => {
  // Arrange
  const probe = tableProbe({ 4101: HELPER_START })

  // Act
  const tree = await recordAdapterTree(
    LLDB_DAP_PID,
    'fallow_types-1a2b3c',
    probe,
  )

  // Assert
  assert.equal(tree, undefined)
})

// protects=a listing that failed records nothing instead of a rejection kept for good (codex-structured-p1 P1-4); fails_when=the failure escapes or is recorded; no_claim=why ps failed
test('a listing that fails records nothing', async () => {
  // Arrange
  const probe: RustProcessProbe = {
    isProcessGone: () => false,
    readStart: async () => undefined,
    listChildren: async () => {
      throw new Error('ps did not answer')
    },
  }

  // Act
  const tree = await recordAdapterTree(
    LLDB_DAP_PID,
    'fallow_types-1a2b3c',
    probe,
  )

  // Assert
  assert.equal(tree, undefined)
})

// protects=a helper whose id was taken by another process between the first listing and the start read is never recorded with that other process's start: the second listing no longer shows it under lldb-dap, so it ended (Codex sketch P1); fails_when=the replacement's start is recorded and holds the run for its lifetime; no_claim=how often ids are reused
test('a helper that left lldb-dap between the two listings is not recorded with another process start', async () => {
  // Arrange
  let listings = 0
  const probe: RustProcessProbe = {
    isProcessGone: () => false,
    readStart: async () => 'Sat Dec 12 19:03:44 2026',
    listChildren: async (parentPid) => {
      if (parentPid !== LLDB_DAP_PID) return []
      listings += 1
      // The first listing shows the helper; by the second it ended and its id runs elsewhere.
      return listings === 1 ? [{ pid: 4101, program: 'debugserver' }] : []
    },
  }

  // Act
  const tree = await recordAdapterTree(
    LLDB_DAP_PID,
    'fallow_types-1a2b3c',
    probe,
  )

  // Assert
  assert.deepEqual(tree, { helpers: [], targets: [] })
})

// protects=a test process whose helper ended before the second listing could list its children is kept as seen (no start), never taken for ended: its children could not be told, and the test may live on under another parent; fails_when=an inconclusive child list reads as "the test left its parent"; no_claim=how the system hands orphans over
test('a test process whose helper ended before the second listing is kept as seen', async () => {
  // Arrange
  let helperListings = 0
  const probe: RustProcessProbe = {
    isProcessGone: () => false,
    readStart: async (pid) => (pid === 4242 ? TEST_START : HELPER_START),
    listChildren: async (parentPid) => {
      if (parentPid === LLDB_DAP_PID)
        return [{ pid: 4101, program: 'debugserver' }]
      helperListings += 1
      // The helper is in the first listing; it ended before its own listing in the second.
      return helperListings === 1
        ? [{ pid: 4242, program: 'fallow_types-1a2b3c' }]
        : undefined
    },
  }

  // Act
  const tree = await recordAdapterTree(
    LLDB_DAP_PID,
    'fallow_types-1a2b3c',
    probe,
  )

  // Assert
  assert.deepEqual(tree, {
    helpers: [HELPER],
    targets: [{ pid: 4242, program: 'fallow_types-1a2b3c', start: undefined }],
  })
})

// protects=a helper seen whose start cannot be read is kept as seen, with no start, so the observation that a helper existed is never dropped (Codex sketch P1); fails_when=the whole listing or the helper is discarded; no_claim=why the start read failed
test('a helper whose start cannot be read is kept as seen with no start', async () => {
  // Arrange
  const probe = tableProbe(
    { 4101: undefined },
    { [LLDB_DAP_PID]: [{ pid: 4101, program: 'debugserver' }] },
  )

  // Act
  const tree = await recordAdapterTree(
    LLDB_DAP_PID,
    'fallow_types-1a2b3c',
    probe,
  )

  // Assert
  assert.deepEqual(tree, {
    helpers: [{ pid: 4101, program: 'debugserver', start: undefined }],
    targets: [],
  })
})

// protects=a later listing that sees a helper an earlier listing missed adds it, and a confirmed start replaces the unconfirmed record of the same id, while a record with another start is kept beside it (Codex sketch P1: key by id and start); fails_when=an earlier listing hides a later helper or a newer process with the same id is dropped; no_claim=how often ids are reused
test('records from listings are merged by id and start', () => {
  // Arrange
  const unconfirmed = { pid: 4101, start: undefined, program: 'debugserver' }
  const newer = {
    pid: 4101,
    start: 'Sat Dec 12 19:03:44 2026',
    program: 'debugserver',
  }

  // Act
  const early = mergeAdapterTrees(
    undefined,
    { helpers: [], targets: [] },
    false,
  )
  const seen = mergeAdapterTrees(
    early,
    { helpers: [unconfirmed], targets: [] },
    false,
  )
  const confirmed = mergeAdapterTrees(
    seen,
    { helpers: [HELPER], targets: [] },
    true,
  )
  const both = mergeAdapterTrees(
    confirmed,
    { helpers: [newer, unconfirmed], targets: [] },
    false,
  )

  // Assert
  assert.deepEqual(seen, {
    helpers: [unconfirmed],
    targets: [],
    coversLaunch: false,
  })
  assert.deepEqual(confirmed, {
    helpers: [HELPER],
    targets: [],
    coversLaunch: true,
  })
  assert.deepEqual(both, {
    helpers: [HELPER, newer],
    targets: [],
    coversLaunch: true,
  })
})

// protects=the real probe reads a parent's children only from a listing that shows the parent; fails_when=an absent parent reads as having no children; no_claim=ps output parsing (listProcesses tests)
test('children are read from a listing only when the parent is in it', () => {
  // Arrange
  const listed = [
    { pid: LLDB_DAP_PID, command: '/usr/bin/lldb-dap' },
    {
      pid: 4101,
      parentPid: LLDB_DAP_PID,
      command:
        '/Library/Developer/CommandLineTools/usr/bin/debugserver --fd 5 --setsid',
    },
  ]

  // Act
  const present = childrenInListing(listed, LLDB_DAP_PID)
  const absent = childrenInListing(listed.slice(1), LLDB_DAP_PID)

  // Assert
  assert.deepEqual(present, [{ pid: 4101, program: 'debugserver' }])
  assert.equal(absent, undefined)
})

/** The one declared stop of the debugger runs. */
const STOP: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/types/src/levenshtein.rs',
  realPath: '/repo/crates/types/src/levenshtein.rs',
  hash: 'a'.repeat(64),
  line: 18,
  column: 9,
  inspections: [{ path: 'typo', mode: 'value', required: true }],
}

/** The process table a debugger run's probe answers from; the test changes it as processes start and end. */
type ProcessTable = {
  running: Record<number, string | undefined>
  children: Record<number, Array<{ pid: number; program: string }>>
  /** How many of the next listings fail as a `ps` that did not answer. */
  failingListings: number
}

/**
 * A fake editor, the real adapter host and the real debugger, with a probe over a process table in which the fake `lldb-dap` is listed only while it lives.
 * @param script - How the fake `lldb-dap` behaves.
 * @param table - The other processes, their children and whether listings fail.
 */
async function stopEvidenceDebugger(
  script: FakeDapScript,
  table: ProcessTable,
) {
  const fake = await fakeLldbEditor(script)
  const asked = { adapterListings: 0 }
  const processProbe: RustProcessProbe = {
    isProcessGone: (pid) => !Object.hasOwn(table.running, pid),
    readStart: async (pid) => table.running[pid],
    listChildren: async (parentPid) => {
      if (parentPid === LLDB_DAP_PID) asked.adapterListings += 1
      if (table.failingListings > 0) {
        table.failingListings -= 1
        throw new Error('ps did not answer')
      }
      const dap = fake.adapters[0]
      // lldb-dap is in a listing only while the fake one lives; another parent while the table runs it.
      const isListed =
        parentPid === LLDB_DAP_PID
          ? dap !== undefined && !dap.isTreeGone()
          : Object.hasOwn(table.running, parentPid)
      return isListed ? (table.children[parentPid] ?? []) : undefined
    },
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: async (path) => path,
      processProbe,
      launchTimeoutMs: 5_000,
    },
  )
  const failures: StudyError[] = []
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: TEST_BINARY,
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: [STOP],
    initCommands: [],
    citedSources: [],
    onOutput: () => undefined,
    onDeclaredStop: () => undefined,
    onLearnerPause: () => undefined,
    onResumed: () => undefined,
    onEnded: () => undefined,
    onFailed: (error) => failures.push(error),
  }
  const launch = () =>
    debug.launch(input, new AbortController().signal).then(
      () => undefined,
      (error: unknown) => error,
    )
  return { ...fake, debug, launch, failures, asked }
}

/** A `lldb-dap` that never names the test (no `process` event at `configurationDone`), never answers the disconnect, and ends only at SIGKILL: a debugger hung before the test was named. */
const HUNG_BEFORE_NAMING: FakeDapScript = {
  onConfigurationDone: () => undefined,
  onDisconnect: () => undefined,
  endsOn: 'SIGKILL',
}

// protects=the BUSY-forever defect (p1/adversarial-native 3, p1/specialist-batched 1, p1/outside-voice 7): a launch that reached lldb-dap with no process and no exited event, whose lldb-dap died at SIGKILL, completes its stop with the test binary named as unconfirmable, and a later stop answers the same without ending the session again; fails_when=every stop reads "the test process may still be running" so the run is never released; no_claim=whether the test still runs
test('a stop after a debugger that never named the test completes and names the test binary', async () => {
  // Arrange
  const harness = await stopEvidenceDebugger(HUNG_BEFORE_NAMING, {
    running: {},
    children: { [LLDB_DAP_PID]: [] },
    failingListings: 0,
  })
  await harness.launch()

  // Act
  const first = await harness.debug.stop(1_000)
  const second = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(first), {
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })
  assert.deepEqual(plain(second), plain(first))
  assert.deepEqual(harness.stopDebuggingCalls, ['lldb-session-1'])
})

// protects=a test the debugger never named is found while lldb-dap lives as its helper's child that runs the test binary, so the stop judges it by identity: it holds while the test runs and confirms once it ended (adversarial-native 3 fix); fails_when=the unnamed test reads "may still be running" on every stop; no_claim=the real process tree
test('a test the debugger never named is found under its helper and judged by its identity', async () => {
  // Arrange
  const table: ProcessTable = {
    running: { 4101: HELPER_START, 4242: TEST_START },
    children: {
      [LLDB_DAP_PID]: [{ pid: 4101, program: 'debugserver' }],
      4101: [{ pid: 4242, program: 'fallow_types-1a2b3c' }],
    },
    failingListings: 0,
  }
  const harness = await stopEvidenceDebugger(HUNG_BEFORE_NAMING, table)
  await harness.launch()

  // Act
  const first = await harness.debug.stop(1_000)
  table.running = {}
  const second = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(first), {
    cleanupConfirmed: false,
    remainingProcesses: [
      'fallow_types-1a2b3c (pid 4242) is still running',
      'debugserver (pid 4101) is still running',
    ],
  })
  assert.deepEqual(plain(second), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
})

// protects=a helper listing that failed is not kept: the stop lists again while lldb-dap lives, records the helper and confirms once it ended (codex-structured-p1 P1-4, red-team 3a); fails_when=the rejected listing reads "could not be listed" on every stop; no_claim=why ps failed
test('a helper listing that failed is listed again at the stop', async () => {
  // Arrange
  const table: ProcessTable = {
    running: { 4101: HELPER_START },
    children: { [LLDB_DAP_PID]: [{ pid: 4101, program: 'debugserver' }] },
    // The listings at the launch's answer and at the process event fail.
    failingListings: 2,
  }
  const harness = await stopEvidenceDebugger({}, table)
  await harness.launch()
  await waitUntil(
    () => table.failingListings === 0,
    'the two listings of the launch failed',
    2_000,
  )

  // Act
  const first = await harness.debug.stop(1_000)
  table.running = {}
  const second = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(first), {
    cleanupConfirmed: false,
    remainingProcesses: ['debugserver (pid 4101) is still running'],
  })
  assert.deepEqual(plain(second), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
})

// protects=a pause lists lldb-dap's tree again when no listing covered the launch, so a helper that outlives a crashed lldb-dap is still named by identity (the brief's "next pause" opportunity); fails_when=only the launch answer, the process event and the stop list; no_claim=the real pause timing
test('a pause lists the helper again when the earlier listings failed', async () => {
  // Arrange
  const table: ProcessTable = {
    running: { 4101: HELPER_START },
    children: { [LLDB_DAP_PID]: [{ pid: 4101, program: 'debugserver' }] },
    // The listings at the launch's answer and at the process event fail.
    failingListings: 2,
  }
  const harness = await stopEvidenceDebugger({}, table)
  await harness.launch()
  await waitUntil(
    () => table.failingListings === 0,
    'the two listings of the launch failed',
    2_000,
  )
  const dap = harness.adapters[0]!

  // Act
  dap.stop(
    { path: STOP.realPath, line: STOP.line, column: 9, name: 'closest_match' },
    'breakpoint',
    [dap.breakpointId(STOP.realPath, STOP.line)],
  )
  // The pause's listing looks at lldb-dap twice: before and after it reads the helper's start.
  await waitUntil(
    () => harness.asked.adapterListings >= 4,
    'the pause listed the helper',
    2_000,
  )
  dap.exit(1)
  const stop = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: false,
    remainingProcesses: ['debugserver (pid 4101) is still running'],
  })
})

// protects=when no listing saw lldb-dap's children while it lived and lldb-dap is gone, the stop completes with the helper named as unconfirmable instead of holding the run (the BUSY-forever class for the helper); fails_when=the stop stays unfinished on every retry; no_claim=whether a helper ran
test('a stop after the debugger died before any listing saw it names the helper as unconfirmable', async () => {
  // Arrange
  const table: ProcessTable = {
    running: {},
    children: {},
    // The listings at the launch's answer and at the process event fail.
    failingListings: 2,
  }
  const harness = await stopEvidenceDebugger({}, table)
  await harness.launch()
  await waitUntil(
    () => table.failingListings === 0,
    'the two listings of the launch failed',
    2_000,
  )
  harness.adapters[0]!.exit(1)

  // Act
  const stop = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [HELPER_NOTICE],
  })
})

/** The launch Codebook registers for one test, with an owner that records each request it hears. */
function expectedLaunch(isStopAdmitted: () => boolean) {
  const heard: string[] = []
  const expected: ExpectedLldbLaunch = {
    workspace: '/repo',
    sessionName: 'codebook rust test rust-run-1',
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    program: TEST_BINARY,
    args: ['--exact', 'levenshtein::tests::closest_match_finds_typo'],
    cwd: '/repo/crates/types',
    env: { PATH: '/usr/bin:/bin' },
    adapterEnv: { PATH: '/usr/bin:/bin' },
    initCommands: [],
    onDapRequest: (request) => heard.push(request.command),
    isStopAdmitted,
    onDapEvent: () => undefined,
    onDapResponse: () => undefined,
    onAdapterExit: () => undefined,
    onProtocolFailure: () => undefined,
  }
  return { expected, heard }
}

/** Starts the adapter of a registered launch through the host's factory and collects what it answers the editor. */
function startAdapter(
  fake: Awaited<ReturnType<typeof fakeLldbEditor>>,
  expected: ExpectedLldbLaunch,
) {
  const registered = fake.host.registerLaunch(expected)
  const descriptor = fake.factory()?.createDebugAdapterDescriptor(
    {
      id: 'session-1',
      configuration: registered.configuration,
      workspaceFolder: { uri: { fsPath: '/repo' } },
    } as unknown as vscode.DebugSession,
    undefined,
  ) as unknown as { implementation: vscode.DebugAdapter }
  const adapter = descriptor.implementation
  const answers: DebugProtocol.ProtocolMessage[] = []
  adapter.onDidSendMessage((message) =>
    answers.push(message as DebugProtocol.ProtocolMessage),
  )
  return { adapter, answers }
}

// protects=a launch the editor sends after the owner admitted a stop or a failure is answered with a DAP error and never reaches lldb-dap, and the owner never hears it, so no target is created and the launch evidence stays "not sent" (codex-structured-p1 P1-1); fails_when=only `disposed` is checked and the sealed launch is forwarded; no_claim=how the editor shows the error
test('a launch after a stop was admitted is answered with an error and never reaches lldb-dap', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, heard } = expectedLaunch(() => true)
  const { adapter, answers } = startAdapter(fake, expected)

  // Act
  adapter.handleMessage({
    seq: 2,
    type: 'request',
    command: 'launch',
    arguments: {},
  })

  // Assert
  assert.deepEqual(
    answers.map((answer) => ({ ...answer })),
    [
      {
        seq: 0,
        type: 'response',
        request_seq: 2,
        command: 'launch',
        success: false,
        message:
          'This Codebook rust-test run ended before its test was launched; nothing ran. Start a new run from Codebook.',
      },
    ],
  )
  assert.deepEqual(fake.adapters[0]?.requests, [])
  assert.deepEqual(heard, [])
})

// protects=a second launch is answered with a DAP error and never reaches lldb-dap, so one run creates one target (codex-structured-p1 P1-1); fails_when=a duplicate launch is forwarded; no_claim=why an editor would send it
test('a second launch is answered with an error and never reaches lldb-dap', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, heard } = expectedLaunch(() => false)
  const { adapter, answers } = startAdapter(fake, expected)

  // Act
  adapter.handleMessage({
    seq: 2,
    type: 'request',
    command: 'launch',
    arguments: {},
  })
  adapter.handleMessage({
    seq: 3,
    type: 'request',
    command: 'launch',
    arguments: {},
  })

  // Assert
  assert.deepEqual(fake.adapters[0]?.commands(), ['launch'])
  assert.deepEqual(heard, ['launch'])
  assert.deepEqual(
    answers
      .filter((answer) => (answer as DebugProtocol.Response).request_seq === 3)
      .map((answer) => ({ ...answer })),
    [
      {
        seq: 0,
        type: 'response',
        request_seq: 3,
        command: 'launch',
        success: false,
        message:
          'Codebook runs the test once; start a new Codebook run to run it again.',
      },
    ],
  )
})

// protects=a stop whose debugger names only processes no later stop can check completes (the service then releases the run, so a new start is not BUSY), and the run's end reads cleanup unconfirmed and names them; fails_when=the stop throws cleanup-unconfirmed for evidence no retry can change; no_claim=the debugger's evidence (debugger tests above)
test('a stop whose debugger can never check a process completes and names it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(harness.run.view().state, 'stopped')
  assert.equal(harness.run.view().cleanupConfirmed, false)
  assert.deepEqual(harness.run.view().cleanupUnconfirmable, [
    TEST_BINARY_NOTICE,
  ])
})

// protects=a process a later stop can check still makes the stop fail cleanup-unconfirmed when another process can never be checked, and the run keeps both; fails_when=an unconfirmable process masks a remaining one; no_claim=the debugger's evidence
test('a stop with a process to check again still fails when another can never be checked', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: ['debugserver (pid 4101) is still running'],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })

  // Act
  const failure = await harness.run.stop().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'cleanup-unconfirmed')
  assert.match(failure.message, /debugserver \(pid 4101\) is still running/)
  assert.deepEqual(harness.run.view().cleanupUnconfirmable, [
    TEST_BINARY_NOTICE,
  ])
})

// protects=a run that failed keeps the processes its release could never check, so the failed run's resource names them too (Codex sketch question 2); fails_when=the failure path keeps only the boolean; no_claim=the debugger's evidence
test('a failed run names the processes its release could never check', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })

  // Act
  harness.debug.input?.onFailed(
    new StudyError(
      'RUST_TEST_FAILED',
      'The debugger ended.',
      undefined,
      undefined,
      undefined,
      {
        reason: 'debugger-exited',
      },
    ),
  )
  await waitUntil(
    () => harness.run.view().cleanupUnconfirmable !== undefined,
    'the failure release kept the notice',
    2_000,
  )

  // Assert
  assert.equal(harness.run.view().cleanupConfirmed, false)
  assert.deepEqual(harness.run.view().cleanupUnconfirmable, [
    TEST_BINARY_NOTICE,
  ])
})

// protects=the run resource names each process Codebook can never check with its private roots hidden; fails_when=the field is dropped or a workspace path reaches the chat; no_claim=the sanitizer itself
test('the run resource names what cleanup can never check with private roots hidden', () => {
  // Arrange
  const view: RustTestView = {
    state: 'stopped',
    testFile: 'src/lib.rs',
    testName: 'tests::closest_match_finds_typo',
    prettyPrintersLoaded: true,
    stops: [{ index: 0, path: 'src/lib.rs', line: 3 }],
    stopsReached: [],
    pauseGeneration: 0,
    captures: [],
    outputTail: [],
    outputTruncated: false,
    cleanupConfirmed: false,
    cleanupUnconfirmable: [
      "the test binary t may still be running: the debugger ended before it named the test's process, so Codebook cannot check it (look for a process running /Users/ada/repo/target/debug/deps/t)",
    ],
  }

  // Act
  const projected = projectRustTestState({
    instanceId: 'instance',
    runId: 'run',
    view,
    itemId: undefined,
    controllable: false,
    stopped: true,
    ending: false,
    hasError: false,
    sanitize: (text) => text.replaceAll('/Users/ada/repo', '<workspace>'),
  })

  // Assert
  assert.equal(projected.rustTest?.cleanupConfirmed, false)
  assert.deepEqual(projected.rustTest?.cleanupUnconfirmable, [
    "the test binary t may still be running: the debugger ended before it named the test's process, so Codebook cannot check it (look for a process running <workspace>/target/debug/deps/t)",
  ])
})
