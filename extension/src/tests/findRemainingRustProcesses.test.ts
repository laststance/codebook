import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  findRemainingRustProcesses,
  type NamedRustTestProcess,
  recordAdapterChildren,
  type RecordedRustProcess,
  type RustProcessProbe,
  type RustSessionEvidence,
} from '../utils/findRemainingRustProcesses'

/** The start a process read while the debugger held it. */
const TEST_START = 'Sat Dec 12 18:42:20 2026'
/** The test process the DAP `process` event named, its start read. */
const TEST_PROCESS: NamedRustTestProcess = {
  pid: 4242,
  program: 'fallow_types-1a2b3c',
  start: Promise.resolve(TEST_START),
}
/** The debug helper `lldb-dap` started. */
const HELPER: RecordedRustProcess = {
  pid: 4241,
  start: 'Sat Dec 12 18:42:19 2026',
  program: 'debugserver',
}

/**
 * A read-only probe over a table of running processes and their starts; a start of `undefined` cannot be read.
 * @param running - The running processes by id, with their starts.
 * @param children - The children of each process.
 */
function tableProbe(
  running: Record<number, string | undefined>,
  children: Record<number, Array<{ pid: number; program: string }>> = {},
): RustProcessProbe {
  return {
    isProcessGone: (pid) => !Object.hasOwn(running, pid),
    readStart: async (pid) => running[pid],
    listChildren: async (parentPid) => children[parentPid] ?? [],
  }
}

/** The evidence of a session whose test ran and was named by its `process` event, plus the test's overrides. */
function evidenceOf(
  overrides: Partial<RustSessionEvidence> = {},
): RustSessionEvidence {
  return {
    targetMayExist: true,
    exitedSeen: false,
    testProcess: TEST_PROCESS,
    ...overrides,
  }
}

/** Judges the evidence with a deadline far enough away. */
function remainingOf(evidence: RustSessionEvidence, probe: RustProcessProbe) {
  return findRemainingRustProcesses(evidence, probe, Date.now() + 5_000)
}

// protects=a session whose launch never reached lldb-dap, or that lldb-dap refused, created no target, so nothing of the test can remain; fails_when=a run refused before launch reads unconfirmed; no_claim=a launch the editor sent but the adapter dropped
test('no target means no test process remains', async () => {
  // Arrange
  const evidence = evidenceOf({ targetMayExist: false, testProcess: undefined })

  // Act
  const remaining = await remainingOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(remaining, [])
})

// protects=the adapter's `exited` event proves the test ended, even when its id is now taken by a live process; fails_when=exited is ignored and the id is judged instead; no_claim=an adapter that lies about the exit
test('an exited event means the test ended', async () => {
  // Arrange
  const evidence = evidenceOf({ exitedSeen: true })

  // Act
  const remaining = await remainingOf(
    evidence,
    tableProbe({ 4242: TEST_START }),
  )

  // Assert
  assert.deepEqual(remaining, [])
})

// protects=no process with the recorded id means the test ended; fails_when=a gone id reads as remaining; no_claim=the speed of the OS's reaping
test('no process with the test id means the test ended', async () => {
  // Arrange
  const evidence = evidenceOf()

  // Act
  const remaining = await remainingOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(remaining, [])
})

// protects=a process with the test's id but another start is another process that took the id: the test ended, and that process is never named or touched; fails_when=pid reuse reads as the test still alive; no_claim=the start reader's precision
test('the test id with another start is another process and the test ended', async () => {
  // Arrange
  const evidence = evidenceOf()

  // Act
  const remaining = await remainingOf(
    evidence,
    tableProbe({ 4242: 'Sat Dec 12 18:59:01 2026' }),
  )

  // Assert
  assert.deepEqual(remaining, [])
})

// protects=the test's id with its own start is the test still running, named with its program and pid so the learner can end it; fails_when=a live test reads as gone; no_claim=why the test outlived its debugger
test('the test id with its own start is the test still running', async () => {
  // Arrange
  const evidence = evidenceOf()

  // Act
  const remaining = await remainingOf(
    evidence,
    tableProbe({ 4242: TEST_START }),
  )

  // Assert
  assert.deepEqual(remaining, [
    'fallow_types-1a2b3c (pid 4242) is still running',
  ])
})

// protects=a live id whose start cannot be read is unknown, and unknown counts as remaining; fails_when=an unreadable start reads as gone; no_claim=why ps failed
test('a live test id whose start cannot be read may still be running', async () => {
  // Arrange
  const evidence = evidenceOf()

  // Act
  const remaining = await remainingOf(evidence, tableProbe({ 4242: undefined }))

  // Assert
  assert.deepEqual(remaining, [
    'fallow_types-1a2b3c (pid 4242) may still be running',
  ])
})

// protects=a launched session that never named its test (no process event) and never reported its end leaves the test unknown, so cleanup reads unconfirmed; fails_when=missing evidence reads as gone; no_claim=why the adapter sent no process event
test('a launched test with neither its id nor its end may still be running', async () => {
  // Arrange
  const evidence = evidenceOf({ testProcess: undefined })

  // Act
  const remaining = await remainingOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(remaining, [
    'the test process may still be running (the debugger reported neither its id nor its end)',
  ])
})

// protects=a test the process event named whose start is still being read when the stop's deadline comes is named by its program and pid as maybe running, not as a test the debugger never named (review F5); fails_when=the id waits on the start read; no_claim=why the read is slow
test('a named test whose start is still being read at the deadline may still be running', async () => {
  // Arrange
  const evidence = evidenceOf({
    testProcess: {
      pid: 4242,
      program: 'fallow_types-1a2b3c',
      start: new Promise<string | undefined>(() => undefined),
    },
  })

  // Act
  const remaining = await findRemainingRustProcesses(
    evidence,
    tableProbe({ 4242: TEST_START }),
    Date.now(),
  )

  // Assert
  assert.deepEqual(remaining, [
    'fallow_types-1a2b3c (pid 4242) may still be running',
  ])
})

// protects=a debug helper recorded while lldb-dap lived that still runs with its own start is named as remaining, also when the test ended; fails_when=helpers are not checked; no_claim=the helper's own exit behavior
test('a debug helper still running with its recorded start is named', async () => {
  // Arrange
  const evidence = evidenceOf({
    exitedSeen: true,
    helpers: Promise.resolve([HELPER]),
  })

  // Act
  const remaining = await remainingOf(
    evidence,
    tableProbe({ 4241: 'Sat Dec 12 18:42:19 2026' }),
  )

  // Assert
  assert.deepEqual(remaining, ['debugserver (pid 4241) is still running'])
})

// protects=a debug helper that is gone counts as ended; fails_when=a gone helper reads as remaining; no_claim=reaping
test('a debug helper that is gone counts as ended', async () => {
  // Arrange
  const evidence = evidenceOf({
    exitedSeen: true,
    helpers: Promise.resolve([HELPER]),
  })

  // Act
  const remaining = await remainingOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(remaining, [])
})

// protects=helpers that could not be listed are unknown, and unknown counts as remaining; fails_when=a failed listing reads as no helper; no_claim=why the listing failed
test('a helper listing that failed counts as a helper that may still run', async () => {
  // Arrange
  const failedListing = Promise.reject(new Error('ps did not answer'))
  // The debugger keeps a handler on the listing from the start, as here.
  failedListing.catch(() => undefined)
  const evidence = evidenceOf({ exitedSeen: true, helpers: failedListing })

  // Act
  const remaining = await remainingOf(evidence, tableProbe({}))

  // Assert
  assert.deepEqual(remaining, [
    "the debugger's helper process may still be running (it could not be listed)",
  ])
})

// protects=with no budget left a start read is not waited for and the live test reads unknown (the stop returns at once); fails_when=a read past the deadline is awaited; no_claim=the bound of the real ps query
test('a start read after the deadline is not waited for', async () => {
  // Arrange
  const probe: RustProcessProbe = {
    isProcessGone: () => false,
    readStart: () => new Promise<string | undefined>(() => undefined),
    listChildren: async () => [],
  }

  // Act
  const remaining = await findRemainingRustProcesses(
    evidenceOf(),
    probe,
    Date.now(),
  )

  // Assert
  assert.deepEqual(remaining, [
    'fallow_types-1a2b3c (pid 4242) may still be running',
  ])
})

// protects=the helpers are recorded as lldb-dap's direct children with the starts read while it lives; fails_when=children are recorded without their starts, so a later check could not tell a reused id; no_claim=the real ps listing
test('the adapter children are recorded with their starts', async () => {
  // Arrange
  const probe = tableProbe(
    { 4241: 'Sat Dec 12 18:42:19 2026' },
    { 4100: [{ pid: 4241, program: 'debugserver' }] },
  )

  // Act
  const helpers = await recordAdapterChildren(4100, probe)

  // Assert
  assert.deepEqual(helpers, [HELPER])
})
